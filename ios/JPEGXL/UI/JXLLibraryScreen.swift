// SPDX-License-Identifier: MIT
// The library: the photos edge to edge in a square grid, as in Photos, or in a results list with sizes.
// A small glass badge on each square tells what JPEG XL did. On a phone, opening one zooms it full screen;
// wide (iPad, an open Duo), the chosen photo fills the pane beside the library.
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct JXLLibraryScreen: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel
    /// True while a photo has the screen, or the wide layout carries its own progress: the root's capsule steps aside.
    @Binding var photoOpen: Bool
    let choosePhotos: () -> Void
    let openFiles: () -> Void
    let pasteImages: (() -> Void)?
    let handleDroppedURLs: (([URL]) -> Void)?
    let reconvertIDs: (([String]) -> Void)?

    @Namespace private var zoom
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.displayScale) private var displayScale
    @SceneStorage("jxl.library.showingList") private var showingList = false
    @State private var selection: String?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var containerWidth: CGFloat = 1024
    @State private var wideSidebarWidth: CGFloat = 380
    @State private var narrowGridPrefetcher = JXLThumbnailWindowPrefetcher(surfaceID: "library-grid-narrow")
    @State private var wideGridPrefetcher = JXLThumbnailWindowPrefetcher(surfaceID: "library-grid-wide")
    @State private var photosChangeCoalescer = JXLPhotosChangeCoalescer()
    @State private var didApplyLaunchViewReset = false
    @State private var showingSettings = false
    @State private var showingAbout = false
    @State private var detailsItem: JXLQueueItem?
    @State private var croppingItem: JXLQueueItem?
    @State private var dropTargeted = false

    init(
        convertVM: PlaceholderConvertViewModel,
        photoOpen: Binding<Bool>,
        choosePhotos: @escaping () -> Void,
        openFiles: @escaping () -> Void,
        pasteImages: (() -> Void)? = nil,
        handleDroppedURLs: (([URL]) -> Void)? = nil,
        reconvertIDs: (([String]) -> Void)? = nil
    ) {
        self.convertVM = convertVM
        _photoOpen = photoOpen
        self.choosePhotos = choosePhotos
        self.openFiles = openFiles
        self.pasteImages = pasteImages
        self.handleDroppedURLs = handleDroppedURLs
        self.reconvertIDs = reconvertIDs
    }

    private var usesWideSplit: Bool {
        horizontalSizeClass == .regular
            && containerWidth >= 680
            && !dynamicTypeSize.isAccessibilitySize
            && !convertVM.queue.items.isEmpty
    }

    private var gridColumnMinimum: CGFloat {
        if dynamicTypeSize.isAccessibilitySize {
            return 220
        }
        return horizontalSizeClass == .regular ? 184 : 156
    }

    private var narrowGridMetrics: JXLThumbnailCellMetrics {
        JXLThumbnailCellMetrics.adaptiveGrid(
            containerWidth: containerWidth,
            horizontalPadding: 24,
            minimumColumnWidth: gridColumnMinimum,
            spacing: 10,
            displayScale: displayScale
        )
    }

    private var wideGridMetrics: JXLThumbnailCellMetrics {
        JXLThumbnailCellMetrics.adaptiveGrid(
            containerWidth: wideSidebarWidth,
            horizontalPadding: 24,
            minimumColumnWidth: 152,
            spacing: 10,
            displayScale: displayScale
        )
    }

    private var trackedLibraryAssetIdentifiers: Set<String> {
        var ids = Set<String>()
        for item in convertVM.queue.items {
            if let src = item.sourceAssetLocalIdentifier, !src.isEmpty {
                ids.insert(src)
            }
            if let saved = item.savedToPhotosAssetIdentifier, !saved.isEmpty {
                ids.insert(saved)
            }
        }
        return ids
    }

    private func configurePhotosChangeCoalescer() {
        photosChangeCoalescer.onCoalescedChange = { change in
            JXLPhotoThumbnailCache.shared.applyCoalescedPhotoChange(change)
            if !change.deletedAssetIDs.isEmpty {
                _ = convertVM.queue.reconcileDeletedPhotoAssets(change.deletedAssetIDs)
            }
        }
        photosChangeCoalescer.startObservingIfAuthorized(trackedAssetIdentifiers: trackedLibraryAssetIdentifiers)
    }

    private func thumbnailDescriptor(at index: Int) -> JXLThumbnailItemDescriptor {
        let items = convertVM.queue.items
        guard index >= 0, index < items.count else { return JXLThumbnailItemDescriptor() }
        let item = items[index]
        return JXLThumbnailItemDescriptor(
            photoAssetIdentifier: item.preferredPhotoAssetIdentifier,
            sourceFilePath: item.sourceFilePath,
            fallbackOutputPath: item.outputFilePath,
            crop: item.options.crop
        )
    }

    var body: some View {
        Group {
            // Wide (iPad, an open Duo) with enough width for both columns: side by side. Slide Over / 1/3 Split / AX5 use one column.
            if usesWideSplit {
                wide
            } else {
                narrow
            }
        }
        .onGeometryChange(for: CGFloat.self) { geo in
            geo.size.width
        } action: { width in
            if width > 0 {
                containerWidth = width
            }
        }
        .onAppear {
            #if DEBUG
            if !didApplyLaunchViewReset {
                didApplyLaunchViewReset = true
                let args = ProcessInfo.processInfo.arguments
                if !args.contains("-JXLPreserveSceneStorage"),
                   (args.contains("-UITestMode") || args.contains("-JXLResetPreferences") || args.contains(where: { $0.hasPrefix("-JXLSample") })) {
                    showingList = false
                }
            }
            #endif
            configurePhotosChangeCoalescer()
        }
        .onDisappear {
            photosChangeCoalescer.stopObserving()
        }
        .onChange(of: convertVM.queue.items.count) { _, _ in
            photosChangeCoalescer.updateTrackedAssetIdentifiers(trackedLibraryAssetIdentifiers)
        }
        .onDrop(of: [.fileURL, .image], isTargeted: $dropTargeted, perform: receiveDrop)
        .sheet(isPresented: $showingSettings) {
            JXLSettingsSheet(convertVM: convertVM)
        }
        .sheet(isPresented: $showingAbout) {
            JXLConverterAboutSheet()
        }
        .sheet(item: $detailsItem) { target in
            JXLItemDetailsSheet(item: target) { newName, nextSide, nextRemoveLoc in
                convertVM.queue.updateItemDetails(
                    id: target.id,
                    newName: newName,
                    longerSide: nextSide,
                    removeLocation: nextRemoveLoc
                )
            }
        }
        .fullScreenCover(item: $croppingItem) { target in
            JXLCropSheet(
                item: target,
                onCancel: { croppingItem = nil },
                onApply: { spec in
                    convertVM.queue.updateItemCrop(id: target.id, crop: spec)
                    croppingItem = nil
                }
            )
        }
        .alert(
            "Clear Finished",
            isPresented: Binding(
                get: { convertVM.pendingUnsavedClearCount != nil },
                set: { if !$0 { convertVM.cancelClearFinished() } }
            ),
            presenting: convertVM.pendingUnsavedClearCount
        ) { _ in
            Button("Clear Finished", role: .destructive) {
                if reduceMotion {
                    convertVM.confirmClearFinished()
                } else {
                    withAnimation(.smooth) { convertVM.confirmClearFinished() }
                }
            }
            Button("Cancel", role: .cancel) {
                convertVM.cancelClearFinished()
            }
        } message: { count in
            Text(JXLConversionQueue.unsavedClearWarningMessage(forCount: count))
        }
    }

    // MARK: Narrow

    private var narrow: some View {
        NavigationStack {
            ScrollView {
                top
                if convertVM.queue.items.isEmpty && convertVM.readingCount == 0 && convertVM.autoSummary.hasActivity {
                    JXLEmptyLibrary(choosePhotos: choosePhotos, openFiles: openFiles)
                        .frame(maxWidth: .infinity)
                } else if showingList {
                    JXLResultsListView(
                        convertVM: convertVM,
                        wide: false,
                        selectedID: nil,
                        onSelectWide: { _ in },
                        onReconvertItem: { item in reconvertIDs?([item.id]) },
                        onEditDetails: { detailsItem = $0 },
                        onCropItem: { croppingItem = $0 }
                    )
                } else if !convertVM.queue.items.isEmpty {
                    let metrics = narrowGridMetrics
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: gridColumnMinimum), spacing: 10)],
                              spacing: 12) {
                        ForEach(Array(convertVM.queue.items.enumerated()), id: \.element.id) { index, item in
                            ZStack(alignment: .top) {
                                NavigationLink(value: item.id) {
                                    JXLLibraryCell(
                                        item: item,
                                        selected: false,
                                        targetPixelSize: metrics.targetPixelSize,
                                        cellIndex: index,
                                        surfaceID: "library-grid-narrow"
                                    )
                                }
                                .buttonStyle(.plain)
                                .matchedTransitionSource(id: item.id, in: zoom)
                                .contextMenu { cellContextMenu(for: item) }
                                .accessibilityHint("Opens this photo.")
                                .accessibilityIdentifier("jxl-photo")

                                JXLThumbnailTopBar(
                                    item: item,
                                    onCrop: { croppingItem = item },
                                    onEditDetails: { detailsItem = item },
                                    onRemove: { removeItem(item) }
                                )
                            }
                            .onAppear {
                                narrowGridPrefetcher.cellDidAppear(
                                    index: index,
                                    itemCount: convertVM.queue.items.count,
                                    metrics: metrics,
                                    itemAt: thumbnailDescriptor(at:)
                                )
                            }
                            .onDisappear {
                                narrowGridPrefetcher.cellDidDisappear(
                                    index: index,
                                    itemCount: convertVM.queue.items.count,
                                    metrics: metrics,
                                    itemAt: thumbnailDescriptor(at:)
                                )
                            }
                        }
                    }
                    .padding(.horizontal, 12)
                    .onChange(of: metrics) { _, updated in
                        narrowGridPrefetcher.updateMetrics(
                            updated,
                            itemCount: convertVM.queue.items.count,
                            itemAt: thumbnailDescriptor(at:)
                        )
                    }
                    .onDisappear {
                        narrowGridPrefetcher.stop()
                    }
                }
                // Under the photos once there are some; an empty library carries it under the invitation.
                if !convertVM.queue.items.isEmpty {
                    JXLWebsiteLink()
                }
            }
            .accessibilityIdentifier("jxl-library-scroll")
            .overlay {
                if convertVM.queue.items.isEmpty && convertVM.readingCount == 0 && !convertVM.autoSummary.hasActivity {
                    // Centered when it fits. At the largest text sizes or in landscape it scrolls instead of clipping.
                    ViewThatFits(in: .vertical) {
                        JXLEmptyLibrary(choosePhotos: choosePhotos, openFiles: openFiles)
                        ScrollView {
                            JXLEmptyLibrary(choosePhotos: choosePhotos, openFiles: openFiles)
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
            }
            .overlay {
                if dropTargeted {
                    RoundedRectangle(cornerRadius: 24)
                        .strokeBorder(Color.accentColor, lineWidth: 3)
                        .padding(8)
                        .allowsHitTesting(false)
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .animation(reduceMotion ? nil : .smooth, value: showsBrief)
            .navigationTitle("JPEG XL")
            .toolbar { libraryToolbar }
            .navigationDestination(for: String.self) { id in
                JXLPhotoScreen(
                    convertVM: convertVM,
                    itemID: id,
                    onReconvert: { item in reconvertIDs?([item.id]) }
                )
                .modifier(JXLZoomNavigationTransitionModifier(enabled: !reduceMotion, sourceID: id, namespace: zoom))
                .onAppear { photoOpen = true }
                .onDisappear { photoOpen = false }
            }
        }
    }

    // MARK: Wide

    /// The photo shown beside the library: the one chosen, or the first while none is.
    private var shownID: String? {
        let items = convertVM.queue.items
        return items.first { $0.id == selection }?.id ?? items.first?.id
    }

    private var converting: Bool { JXLTotals(items: convertVM.queue.items).waiting > 0 }

    private var wide: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            ScrollView {
                top
                Group {
                    if showingList {
                        JXLResultsListView(
                            convertVM: convertVM,
                            wide: true,
                            selectedID: shownID,
                            onSelectWide: { selection = $0 },
                            onReconvertItem: { item in reconvertIDs?([item.id]) },
                            onEditDetails: { detailsItem = $0 },
                            onCropItem: { croppingItem = $0 }
                        )
                    } else {
                        let metrics = wideGridMetrics
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 152), spacing: 10)], spacing: 12) {
                            ForEach(Array(convertVM.queue.items.enumerated()), id: \.element.id) { index, item in
                                ZStack(alignment: .top) {
                                    Button {
                                        selection = item.id
                                    } label: {
                                        JXLLibraryCell(
                                            item: item,
                                            selected: item.id == shownID,
                                            targetPixelSize: metrics.targetPixelSize,
                                            cellIndex: index,
                                            surfaceID: "library-grid-wide"
                                        )
                                    }
                                    .buttonStyle(.plain)
                                    .contextMenu { cellContextMenu(for: item) }
                                    .accessibilityHint("Shows this photo in the detail pane.")
                                    .accessibilityIdentifier("jxl-photo")

                                    JXLThumbnailTopBar(
                                        item: item,
                                        onCrop: { croppingItem = item },
                                        onEditDetails: { detailsItem = item },
                                        onRemove: { removeItem(item) }
                                    )
                                }
                                .onAppear {
                                    wideGridPrefetcher.cellDidAppear(
                                        index: index,
                                        itemCount: convertVM.queue.items.count,
                                        metrics: metrics,
                                        itemAt: thumbnailDescriptor(at:)
                                    )
                                }
                                .onDisappear {
                                    wideGridPrefetcher.cellDidDisappear(
                                        index: index,
                                        itemCount: convertVM.queue.items.count,
                                        metrics: metrics,
                                        itemAt: thumbnailDescriptor(at:)
                                    )
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .onGeometryChange(for: CGFloat.self) { geo in
                            geo.size.width
                        } action: { width in
                            if width > 0 {
                                wideSidebarWidth = width
                            }
                        }
                        .onChange(of: metrics) { _, updated in
                            wideGridPrefetcher.updateMetrics(
                                updated,
                                itemCount: convertVM.queue.items.count,
                                itemAt: thumbnailDescriptor(at:)
                            )
                        }
                        .onDisappear {
                            wideGridPrefetcher.stop()
                        }
                    }
                }
                .sensoryFeedback(.selection, trigger: selection)
                JXLWebsiteLink()
            }
            .accessibilityIdentifier("jxl-library-scroll")
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("JPEG XL")
            .toolbar(removing: .sidebarToggle)
            .toolbar { libraryToolbar }
            // The conversion floats over the foot of the library, not over the photo and its own bar.
            .safeAreaInset(edge: .bottom) {
                if converting {
                    JXLProgressCapsule(queue: convertVM.queue)
                        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(reduceMotion ? nil : .smooth, value: converting)
            .navigationSplitViewColumnWidth(min: 320, ideal: 380, max: 480)
        } detail: {
            NavigationStack {
                if let id = shownID {
                    // A new identity for each photo, so its decode, loupe and saved tick start fresh.
                    JXLPhotoScreen(
                        convertVM: convertVM,
                        itemID: id,
                        onReconvert: { item in reconvertIDs?([item.id]) },
                        hidesTabBar: false
                    )
                    .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
                    .id(id)
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onAppear { photoOpen = true }
        .onDisappear { photoOpen = false }
    }

    // MARK: Shared

    private var showsBrief: Bool {
        let totals = JXLTotals(items: convertVM.queue.items)
        guard totals.waiting == 0 else { return false }
        return totals.converted > 0 || convertVM.autoSummary.hasActivity
    }

    private var briefTotals: JXLTotals {
        let queueTotals = JXLTotals(items: convertVM.queue.items)
        guard convertVM.autoSummary.hasActivity else { return queueTotals }
        let manualItems = convertVM.queue.items.filter { $0.sourceAssetLocalIdentifier == nil }
        let manualTotals = JXLTotals(items: manualItems)
        let combinedConverted = manualTotals.converted + convertVM.autoSummary.convertedCount
        let combinedSaved = manualTotals.savedBytes + convertVM.autoSummary.savedBytes
        var out = JXLTotals(items: [])
        out.converted = max(queueTotals.converted, combinedConverted)
        out.sourceBytes = max(queueTotals.savedBytes, combinedSaved)
        out.outputBytes = 0
        out.allExact = !convertVM.queue.items.isEmpty && queueTotals.allExact && combinedConverted == queueTotals.converted
        return out
    }

    private func removeItem(_ item: JXLQueueItem) {
        if reduceMotion {
            convertVM.queue.remove(id: item.id)
        } else {
            withAnimation(.smooth) { convertVM.queue.remove(id: item.id) }
        }
    }

    @ViewBuilder private func cellContextMenu(for item: JXLQueueItem) -> some View {
        if item.state == .completed {
            if item.savedToPhotosAssetIdentifier == nil {
                Button("Save to Photos", systemImage: "square.and.arrow.down") {
                    convertVM.saveCompletedItemToPhotos(item)
                }
            }
            Button("Save to Files", systemImage: "folder") {
                convertVM.prepareFilesExport(for: item)
            }
            if item.canRestoreJPEG {
                Button("Restore Original JPEG", systemImage: "arrow.uturn.backward") {
                    convertVM.restoreOriginalJPEG(for: item)
                }
            }
        }
        Button("Image details", systemImage: "pencil") {
            detailsItem = item
        }
        if item.convertedBackExtension == nil {
            Button("Convert Again", systemImage: "slider.horizontal.3") {
                reconvertIDs?([item.id])
            }
        }
        Section {
            Button("Remove", systemImage: "trash", role: .destructive) {
                if reduceMotion {
                    convertVM.queue.remove(id: item.id)
                } else {
                    withAnimation(.smooth) { convertVM.queue.remove(id: item.id) }
                }
            }
        }
    }

    @ViewBuilder private var top: some View {
        if showsBrief {
            let unsavedToPhotosCount = convertVM.queue.items.filter {
                $0.state == .completed && $0.outputFilePath != nil && $0.savedToPhotosAssetIdentifier == nil
            }.count
            let exportableCount = convertVM.queue.items.filter {
                $0.state == .completed && $0.outputFilePath != nil
            }.count
            JXLBrief(
                totals: briefTotals,
                skippedLine: convertVM.autoSummary.skippedSummaryLine,
                isSavingAll: convertVM.isSavingAll,
                saveAllToPhotos: unsavedToPhotosCount >= 2
                    ? { Task { _ = await convertVM.saveAllCompletedToPhotos() } }
                    : nil,
                saveAllAsZip: exportableCount >= 2
                    ? { Task { await convertVM.prepareAllFilesZipExportAsync() } }
                    : nil
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
            .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(.blurReplace))
        }
        if convertVM.readingCount > 0 {
            // Between Convert and the first square, the originals are still coming out of Photos;
            // size and quality controls remain editable for photos still arriving.
            HStack(spacing: 10) {
                ProgressView()
                Text("Reading \(JXLWords.photos(convertVM.readingCount))")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Button {
                    showingSettings = true
                } label: {
                    Label("Settings", systemImage: "slider.horizontal.3")
                        .labelStyle(.iconOnly)
                        .font(.subheadline.weight(.semibold))
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
                .hoverEffect(.highlight)
                .accessibilityLabel("Settings")
                .accessibilityHint("Edits size and quality choices for photos still downloading from iCloud.")
                .accessibilityIdentifier("jxl-reading-settings")
            }
            .padding(.vertical, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-reading")
        }
    }

    @ToolbarContentBuilder private var libraryToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Button("Choose Photos", systemImage: "photo.on.rectangle", action: choosePhotos)
                Button("Open Files", systemImage: "folder", action: openFiles)
                if let pasteImages, UIPasteboard.general.hasImages {
                    Button("Paste Photos", systemImage: "doc.on.clipboard", action: pasteImages)
                }
            } label: {
                Label("Add", systemImage: "plus")
            }
            .accessibilityHint("Choose photos from your library, open files, or paste images.")
            .accessibilityIdentifier("jxl-add")

            Menu {
                if !convertVM.queue.items.isEmpty {
                    Button(
                        showingList ? "Show as Grid" : "Show as List",
                        systemImage: showingList ? "square.grid.2x2" : "list.bullet"
                    ) {
                        if reduceMotion {
                            showingList.toggle()
                        } else {
                            withAnimation(reduceMotion ? nil : .smooth) { showingList.toggle() }
                        }
                    }
                    .accessibilityIdentifier("jxl-toggle-list")
                }

                let completedItems = convertVM.queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }
                let unsavedToPhotos = completedItems.filter { $0.savedToPhotosAssetIdentifier == nil }
                if !completedItems.isEmpty {
                    Section {
                        if !unsavedToPhotos.isEmpty {
                            Button("Save All to Photos", systemImage: "square.and.arrow.down.on.square") {
                                Task { _ = await convertVM.saveAllCompletedToPhotos() }
                            }
                        }
                        Button("Save All as ZIP", systemImage: "doc.zipper") {
                            Task { await convertVM.prepareAllFilesZipExportAsync() }
                        }
                    }
                }

                let reconvertable = convertVM.queue.items.filter { $0.convertedBackExtension == nil }.map(\.id)
                if !reconvertable.isEmpty, let reconvertIDs {
                    Button("Convert Again", systemImage: "slider.horizontal.3") {
                        reconvertIDs(reconvertable)
                    }
                }

                Button("Settings", systemImage: "gearshape") {
                    showingSettings = true
                }
                .accessibilityIdentifier("jxl-open-settings")

                Button("About JPEG XL", systemImage: "info.circle") {
                    showingAbout = true
                }

                if !convertVM.queue.items.isEmpty {
                    Section {
                        Button("Clear Finished", systemImage: "trash", role: .destructive) {
                            if convertVM.queue.unsavedCompletedCount > 0 || reduceMotion {
                                _ = convertVM.requestClearFinished()
                            } else {
                                withAnimation(.smooth) { _ = convertVM.requestClearFinished() }
                            }
                        }
                        .accessibilityIdentifier("jxl-clear-finished")
                    }
                }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            .accessibilityHint("Shows view, batch save, reconvert, settings, about, and clear options.")
            .accessibilityIdentifier("jxl-library-menu")
        }
    }

    private func receiveDrop(_ providers: [NSItemProvider]) -> Bool {
        guard let handleDroppedURLs, !providers.isEmpty else { return false }
        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.drop-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        Task {
            var collectedURLs: [URL] = []
            for (index, provider) in providers.enumerated() {
                if let stagedURL = await Self.stageDroppedProvider(provider, index: index, into: stagingDir) {
                    collectedURLs.append(stagedURL)
                }
            }
            if !collectedURLs.isEmpty {
                handleDroppedURLs(collectedURLs)
            } else {
                try? FileManager.default.removeItem(at: stagingDir)
            }
        }
        return true
    }

    nonisolated private static func stageDroppedProvider(
        _ provider: NSItemProvider,
        index: Int,
        into directory: URL
    ) async -> URL? {
        if provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            let typeId = provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
                ? JXLUTType.jpegXL.identifier
                : (provider.registeredTypeIdentifiers.first { id in
                    UTType(id)?.conforms(to: .image) == true
                } ?? UTType.image.identifier)
            let suggested = provider.suggestedName ?? "Dropped-\(index + 1)"
            let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
            let copied: URL? = await withTaskCancellationHandler {
                await withCheckedContinuation { cont in
                    let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                    let progress = provider.loadFileRepresentation(forTypeIdentifier: typeId) { tempURL, _ in
                        guard let tempURL else {
                            gate.resume(returning: nil)
                            return
                        }
                        let ext = tempURL.pathExtension.isEmpty
                            ? (UTType(typeId)?.preferredFilenameExtension ?? "png")
                            : tempURL.pathExtension
                        let stem = (suggested as NSString).deletingPathExtension
                        let baseStem = JXLSharedContainer.sanitizeFilename(stem.isEmpty ? "Dropped-\(index + 1)" : stem)
                        let cleanExt = JXLSharedContainer.sanitizeFilename(ext)
                        let dst = Self.uniqueDroppedFileURL(in: directory, stem: baseStem, ext: cleanExt)
                        if (try? FileManager.default.copyItem(at: tempURL, to: dst)) != nil {
                            gate.resume(returning: dst)
                        } else {
                            gate.resume(returning: nil)
                        }
                    }
                    progressBox.install(progress)
                }
            } onCancel: {
                progressBox.cancel()
            }
            if let copied { return copied }
        }

        if provider.canLoadObject(ofClass: UIImage.self) {
            let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
            return await withTaskCancellationHandler {
                await withCheckedContinuation { cont in
                    let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: nil) })
                    let progress = provider.loadObject(ofClass: UIImage.self) { obj, _ in
                        guard let image = obj as? UIImage, let png = image.pngData() else {
                            gate.resume(returning: nil)
                            return
                        }
                        let dst = Self.uniqueDroppedFileURL(in: directory, stem: "Dropped-\(index + 1)", ext: "png")
                        if (try? png.write(to: dst, options: .atomic)) != nil {
                            gate.resume(returning: dst)
                        } else {
                            gate.resume(returning: nil)
                        }
                    }
                    progressBox.install(progress)
                }
            } onCancel: {
                progressBox.cancel()
            }
        }
        return nil
    }

    nonisolated private static func uniqueDroppedFileURL(in directory: URL, stem: String, ext: String) -> URL {
        var candidate = directory.appendingPathComponent("\(stem).\(ext)", isDirectory: false)
        var counter = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = directory.appendingPathComponent("\(stem)-\(counter).\(ext)", isDirectory: false)
            counter += 1
        }
        return candidate
    }
}

/// One square, filled by the photo. Converting shows a ring, done shows the change in size.
private struct JXLZoomNavigationTransitionModifier: ViewModifier {
    let enabled: Bool
    let sourceID: String
    let namespace: Namespace.ID

    func body(content: Content) -> some View {
        if enabled {
            content.navigationTransition(.zoom(sourceID: sourceID, in: namespace))
        } else {
            content
        }
    }
}

struct JXLThumbnailTopBar: View {
    let item: JXLQueueItem
    let onCrop: () -> Void
    let onEditDetails: () -> Void
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            if item.isStillConverterItem {
                Button(action: onCrop) {
                    Image(systemName: "crop")
                        .font(.subheadline.weight(.semibold))
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .hoverEffect(.highlight)
                .accessibilityLabel("Crop \(item.filename)")
                .accessibilityHint("Opens crop and straighten for \(item.filename).")
                .accessibilityIdentifier("jxl-thumb-crop")
            } else {
                Color.clear
                    .frame(width: 44, height: 44)
                    .allowsHitTesting(false)
            }

            Spacer(minLength: 2)

            Button(action: onEditDetails) {
                Image(systemName: "pencil")
                    .font(.subheadline.weight(.semibold))
                    .frame(width: 34, height: 34)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .hoverEffect(.highlight)
            .accessibilityLabel("Edit details for \(item.filename)")
            .accessibilityHint("Edits file name, size, and location options for \(item.filename).")
            .accessibilityIdentifier("jxl-thumb-edit")

            Spacer(minLength: 2)

            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .frame(width: 34, height: 34)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .hoverEffect(.highlight)
            .accessibilityLabel("Remove \(item.filename)")
            .accessibilityHint("Removes \(item.filename) from the library.")
            .accessibilityIdentifier("jxl-thumb-remove")
        }
        .padding(.horizontal, 4)
        .padding(.top, 4)
    }
}

struct JXLLibraryCell: View {
    let item: JXLQueueItem
    let selected: Bool
    var targetPixelSize: CGSize = CGSize(width: 480, height: 480)
    var cellIndex: Int = 0
    var surfaceID: String = "library-grid"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var image: UIImage?

    private var maxPixelSide: CGFloat {
        max(targetPixelSize.width, targetPixelSize.height)
    }

    private var shownImage: UIImage? {
        if let image { return image }
        if let assetID = item.preferredPhotoAssetIdentifier,
           let cached = JXLPhotoThumbnailCache.shared.cachedImage(assetIdentifier: assetID, targetSize: targetPixelSize) {
            return cached
        }
        return JXLThumbnails.shared.cachedImage(
            atPath: item.sourceFilePath,
            fallbackOutputPath: item.outputFilePath,
            maxPixel: maxPixelSide,
            crop: item.options.crop
        )
    }

    var body: some View {
        let displayed = shownImage
        VStack(alignment: .leading, spacing: 6) {
            Color(.secondarySystemFill)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let displayed {
                        Image(uiImage: displayed)
                            .resizable()
                            .scaledToFill()
                            .transition(.opacity)
                    }
                }
                .clipShape(.rect(cornerRadius: 16))
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(Color.accentColor, lineWidth: colorSchemeContrast == .increased ? 3.5 : 3)
                    } else if colorSchemeContrast == .increased {
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    badge
                        .padding(6)
                }

            VStack(alignment: .leading, spacing: 2) {
                Text(item.effectiveOutputFilename)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                Text(JXLResultNotes.rowLine(for: item))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(item.state == .failed ? Color.red : Color.secondary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            }
            .padding(.horizontal, 2)
        }
        .contentShape(Rectangle())
        .task(id: "\(item.sourceFilePath)#\(item.outputFilePath ?? "")#\(item.preferredPhotoAssetIdentifier ?? "")#\(Int(targetPixelSize.width))x\(Int(targetPixelSize.height))#\(item.options.crop?.cacheKey ?? "full")") {
            if let immediate = shownImage {
                if image !== immediate {
                    image = immediate
                }
                #if DEBUG
                JXLThumbnailScrollTelemetry.shared.cellDidRenderImage(surface: surfaceID, itemID: item.id)
                #endif
                return
            }
            var loaded: UIImage?
            if let assetID = item.preferredPhotoAssetIdentifier {
                loaded = await JXLPhotoThumbnailCache.shared.loadThumbnail(
                    assetIdentifier: assetID,
                    targetSize: targetPixelSize
                ) { degraded in
                    if image == nil {
                        image = degraded
                    }
                }
            }
            if loaded == nil && !Task.isCancelled {
                loaded = await JXLThumbnails.shared.load(
                    sourcePath: item.sourceFilePath,
                    fallbackOutputPath: item.outputFilePath,
                    maxPixel: maxPixelSide,
                    crop: item.options.crop
                )
            }
            guard !Task.isCancelled, let loaded else { return }
            if reduceMotion || image != nil {
                image = loaded
            } else {
                withAnimation(.easeOut(duration: 0.2)) { image = loaded }
            }
            #if DEBUG
            JXLThumbnailScrollTelemetry.shared.cellDidRenderImage(surface: surfaceID, itemID: item.id)
            #endif
        }
        #if DEBUG
        .onAppear {
            JXLThumbnailScrollTelemetry.shared.cellDidAppear(
                surface: surfaceID,
                itemID: item.id,
                index: cellIndex,
                hasImageNow: shownImage != nil
            )
        }
        .onDisappear {
            JXLThumbnailScrollTelemetry.shared.cellDidDisappear(surface: surfaceID, itemID: item.id)
        }
        #endif
        .hoverEffect(.highlight)
        .accessibilityLabel(item.displayStem)
        .accessibilityValue(cellAccessibilityValue)
        .accessibilityHint(item.state == .failed ? (item.errorMessage ?? "Conversion failed.") : "")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var cellAccessibilityValue: String {
        switch item.state {
        case .completed:
            if let backExt = item.convertedBackExtension {
                return backExt.uppercased()
            }
            if let output = item.outputBytes {
                return JXLWords.change(from: item.sourceBytes, to: output)
            }
            return "Converted"
        case .running:
            return "Converting, \(Int((item.progress * 100).rounded())) percent"
        case .pending:
            return "Waiting"
        case .failed:
            return "Failed"
        case .canceled:
            return "Canceled"
        }
    }

    @ViewBuilder private var badge: some View {
        switch item.state {
        case .completed:
            if let backExt = item.convertedBackExtension {
                Text(backExt.uppercased())
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .glassEffect(.regular, in: .capsule)
            } else if let output = item.outputBytes {
                Text(JXLWords.change(from: item.sourceBytes, to: output))
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .glassEffect(.regular, in: .capsule)
            }
        case .running:
            Gauge(value: item.progress) {
                EmptyView()
            }
            .gaugeStyle(.accessoryCircularCapacity)
            .scaleEffect(0.4)
            .frame(width: 26, height: 26)
            .glassEffect(.regular, in: .circle)
        case .pending:
            Image(systemName: "clock")
                .font(.caption2.weight(.semibold))
                .padding(6)
                .glassEffect(.regular, in: .circle)
        case .failed:
            Image(systemName: "exclamationmark")
                .font(.caption2.weight(.bold))
                .padding(6)
                .glassEffect(.regular.tint(.red.opacity(0.6)), in: .circle)
        case .canceled:
            EmptyView()
        }
    }
}

/// A short brief at the top of the library, in the app's own voice, with Save All actions and skipped-photo counts.
struct JXLBrief: View {
    let totals: JXLTotals
    var skippedLine: String? = nil
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    var isSavingAll: Bool = false
    var saveAllToPhotos: (() -> Void)? = nil
    var saveAllAsZip: (() -> Void)? = nil

    private var title: String {
        totals.savedBytes > 0
            ? "\(JXLWords.bytes(totals.savedBytes)) saved"
            : "\(JXLWords.photos(totals.converted)) converted"
    }

    private var detail: String? {
        let exact: String? = totals.converted > 0 && totals.allExact ? "No pixels changed." : nil
        guard totals.savedBytes > 0 else { return exact }
        let converted = "\(JXLWords.photos(totals.converted)) converted."
        return exact.map { "\(converted) \($0)" } ?? converted
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.title2.weight(.bold))
            if let detail {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let skippedLine {
                Text(skippedLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("jxl-brief-skipped")
            }
            if totals.converted >= 2, saveAllToPhotos != nil || saveAllAsZip != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { batchButtons }
                    VStack(alignment: .leading, spacing: 8) { batchButtons }
                }
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 26))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 26)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-brief")
    }

    @ViewBuilder private var batchButtons: some View {
        if let saveAllToPhotos {
            Button("Save All to Photos", systemImage: "square.and.arrow.down.on.square", action: saveAllToPhotos)
                .buttonStyle(.glassProminent)
                .controlSize(.small)
                .disabled(isSavingAll)
                .accessibilityHint("Saves all converted images to your Photos library.")
                .accessibilityIdentifier("jxl-save-all-photos")
        }
        if let saveAllAsZip {
            Button("Save All as ZIP", systemImage: "doc.zipper", action: saveAllAsZip)
                .buttonStyle(.glass)
                .controlSize(.small)
                .accessibilityHint("Exports all converted files together as one ZIP archive.")
                .accessibilityIdentifier("jxl-save-all-zip")
        }
    }
}

/// The app's page and its privacy policy, plainly (the owner, 29 Nov: each iOS app links to its web page with a plain
/// website link; App Review asks for a labelled privacy policy link inside the app).
struct JXLWebsiteLink: View {
    @State private var reporting = false

    var body: some View {
        VStack(spacing: 14) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 20) { siteLinks }
                VStack(spacing: 8) { siteLinks }
            }
            // Feedback opens the person's browser with the report; the app itself sends nothing.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { feedbackControls }
                VStack(spacing: 6) { feedbackControls }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.vertical, 24)
        .sheet(isPresented: $reporting) { JXLFeedbackSheet() }
    }

    @ViewBuilder private var siteLinks: some View {
        if let websiteURL = URL(string: "https://rapier.website/jxl") {
            Link("Website", destination: websiteURL)
                .accessibilityHint("Opens the JPEG XL project page in your browser.")
                .accessibilityIdentifier("jxl-website")
        }
        if let privacyURL = URL(string: "https://rapier.website/privacy") {
            Link("Privacy Policy", destination: privacyURL)
                .accessibilityHint("Opens the privacy policy in your browser.")
                .accessibilityIdentifier("jxl-privacy")
        }
    }

    @ViewBuilder private var feedbackControls: some View {
        Text("Feedback")
        Button("Report") { reporting = true }
            .buttonStyle(.glass)
            .controlSize(.small)
            .accessibilityLabel("Report feedback")
            .accessibilityHint("Opens a sheet to draft a problem report or idea.")
            .accessibilityIdentifier("jxl-feedback")
    }
}

struct JXLEmptyLibrary: View {
    let choosePhotos: () -> Void
    let openFiles: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "photo.stack")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Smaller photos")
                .font(.title.weight(.bold))
                .multilineTextAlignment(.center)
            Text("Convert photos to JPEG XL with no pixels changed, or smaller still.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 320)
            GlassEffectContainer(spacing: 12) {
                // Side by side when both fit; one above the other when the text is large.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { buttons }
                    VStack(spacing: 12) { buttons }
                }
                .controlSize(.large)
            }
            .padding(.top, 6)
            JXLWebsiteLink()
        }
        .padding(32)
    }

    @ViewBuilder private var buttons: some View {
        Button("Choose Photos", systemImage: "photo.on.rectangle", action: choosePhotos)
            .buttonStyle(.glassProminent)
            .accessibilityHint("Picks photos from your Photos library to convert.")
        Button("Open Files", systemImage: "folder", action: openFiles)
            .buttonStyle(.glass)
            .accessibilityHint("Picks images or folders from Files to convert or view.")
    }
}

/// Expands navigation bar button hit/accessibility frames to Apple's 44x44pt minimum without altering Liquid Glass visuals.
struct JXLToolbarHitTargetEnforcer: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> JXLToolbarHitTargetViewController {
        JXLToolbarHitTargetViewController()
    }

    func updateUIViewController(_ uiViewController: JXLToolbarHitTargetViewController, context: Context) {
        uiViewController.scheduleBarHitTargetSync()
    }
}

final class JXLToolbarHitTargetViewController: UIViewController {
    private static let minimumHitDimension: CGFloat = 44.5
    private weak var observedBar: UINavigationBar?
    private weak var barObserverView: JXLNavBarLayoutObserverView?
    private var notificationObservers: [NSObjectProtocol] = []

    override func loadView() {
        let passiveView = UIView(frame: .zero)
        passiveView.backgroundColor = .clear
        passiveView.isOpaque = false
        passiveView.isUserInteractionEnabled = false
        passiveView.isAccessibilityElement = false
        passiveView.accessibilityElementsHidden = true
        self.view = passiveView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let center = NotificationCenter.default
        let names: [Notification.Name] = [
            UIDevice.orientationDidChangeNotification,
            UIContentSizeCategory.didChangeNotification,
        ]
        for name in names {
            let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.scheduleBarHitTargetSync()
                }
            }
            notificationObservers.append(token)
        }
    }

    deinit {
        for token in notificationObservers {
            NotificationCenter.default.removeObserver(token)
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        scheduleBarHitTargetSync()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        syncBarHitTargetsNow()
        scheduleBarHitTargetSync(settledDelays: [0.05, 0.18, 0.4])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        scheduleBarHitTargetSync()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.syncBarHitTargetsNow()
            self?.scheduleBarHitTargetSync(settledDelays: [0.1])
        }
    }

    func scheduleBarHitTargetSync(settledDelays: [TimeInterval] = []) {
        DispatchQueue.main.async { [weak self] in
            self?.syncBarHitTargetsNow()
        }
        for delay in settledDelays {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.syncBarHitTargetsNow()
            }
        }
    }

    fileprivate func syncBarHitTargetsNow() {
        guard let navBar = resolveNavigationBar() else { return }
        attachObserverIfNeeded(to: navBar)
        guard navBar.window != nil, !navBar.isHidden, navBar.alpha > 0.01 else { return }
        Self.applyMinimumAccessibilityFrames(in: navBar, rootBar: navBar)
    }

    private func resolveNavigationBar() -> UINavigationBar? {
        if let bar = navigationController?.navigationBar {
            return bar
        }
        var responder: UIResponder? = view
        while let current = responder {
            if let vc = current as? UIViewController, let bar = vc.navigationController?.navigationBar {
                return bar
            }
            if let nav = current as? UINavigationController {
                return nav.navigationBar
            }
            responder = current.next
        }
        var ancestor = view.superview
        var depth = 0
        while let current = ancestor, depth < 12 {
            if let bar = current.subviews.first(where: { $0 is UINavigationBar }) as? UINavigationBar {
                return bar
            }
            ancestor = current.superview
            depth += 1
        }
        return nil
    }

    private func attachObserverIfNeeded(to navBar: UINavigationBar) {
        if observedBar === navBar, barObserverView?.superview === navBar {
            return
        }
        barObserverView?.removeFromSuperview()
        let spy = JXLNavBarLayoutObserverView(frame: navBar.bounds)
        spy.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        spy.onLayout = { [weak self] in
            self?.scheduleBarHitTargetSync()
        }
        navBar.insertSubview(spy, at: 0)
        observedBar = navBar
        barObserverView = spy
    }

    private static func applyMinimumAccessibilityFrames(in current: UIView, rootBar: UINavigationBar) {
        guard current !== rootBar else {
            for child in current.subviews {
                applyMinimumAccessibilityFrames(in: child, rootBar: rootBar)
            }
            return
        }
        if current is JXLNavBarLayoutObserverView {
            return
        }
        guard !current.isHidden, current.alpha > 0.01 else { return }

        let bounds = current.bounds
        if (current is UIControl || current.isAccessibilityElement),
           bounds.width >= 16,
           bounds.height >= 16,
           (bounds.width < 44 || bounds.height < 44) {
            let dx = min(0, (bounds.width - minimumHitDimension) * 0.5)
            let dy = min(0, (bounds.height - minimumHitDimension) * 0.5)
            let expanded = bounds.insetBy(dx: dx, dy: dy)
            current.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(expanded, in: current)
        }

        for child in current.subviews {
            applyMinimumAccessibilityFrames(in: child, rootBar: rootBar)
        }
    }
}

private final class JXLNavBarLayoutObserverView: UIView {
    var onLayout: (() -> Void)?
    private var lastBoundsSize: CGSize = .zero
    private var lastWindowOrigin: CGPoint = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        false
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            onLayout?()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let currentOrigin = window.map { convert(bounds.origin, to: $0) } ?? .zero
        if bounds.size != lastBoundsSize || currentOrigin != lastWindowOrigin {
            lastBoundsSize = bounds.size
            lastWindowOrigin = currentOrigin
            onLayout?()
        }
    }
}
