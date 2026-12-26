// SPDX-License-Identifier: MIT
import SwiftUI
import UIKit
import UniformTypeIdentifiers

private struct JXLLibraryViewportMetrics: Equatable {
    var width: CGFloat
    var safeHeight: CGFloat
}

struct JXLLibraryScreen: View {
    var convertVM: JXLConvertViewModel
    @Binding var photoOpen: Bool
    let choosePhotos: () -> Void
    let openFiles: () -> Void
    let pasteImages: (() -> Void)?
    let handleDroppedURLs: (([URL]) -> Void)?
    let reconvertIDs: (([String]) -> Void)?

    @Namespace private var zoom
    @Environment(\.jxlTestEnvironment) private var testEnvironment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.displayScale) private var displayScale
    @Environment(\.scenePhase) private var scenePhase
    @SceneStorage("jxl.library.showingList") private var showingList = false
    @State private var selection: String?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var containerWidth: CGFloat = 1024
    @State private var safeViewportHeight: CGFloat = 0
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
    @State private var hasPasteboardImages = UIPasteboard.general.hasImages

    init(
        convertVM: JXLConvertViewModel,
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
            if usesWideSplit {
                wide
            } else {
                narrow
            }
        }
        .onGeometryChange(for: JXLLibraryViewportMetrics.self) { geo in
            JXLLibraryViewportMetrics(
                width: geo.size.width,
                safeHeight: max(0, geo.size.height - geo.safeAreaInsets.top - geo.safeAreaInsets.bottom)
            )
        } action: { metrics in
            if metrics.width > 0 {
                containerWidth = metrics.width
            }
            if metrics.safeHeight > 0 {
                safeViewportHeight = metrics.safeHeight
            }
        }
        .onAppear {
            #if DEBUG
            if !didApplyLaunchViewReset {
                didApplyLaunchViewReset = true
                if testEnvironment.launch.resetsLaunchNavigation {
                    showingList = false
                }
            }
            #endif
            hasPasteboardImages = UIPasteboard.general.hasImages
            configurePhotosChangeCoalescer()
        }
        .onDisappear {
            photosChangeCoalescer.stopObserving()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                hasPasteboardImages = UIPasteboard.general.hasImages
            }
        }
        .task {
            for await _ in JXLNotificationToken.signals(named: [
                UIPasteboard.changedNotification,
                UIPasteboard.removedNotification,
            ]) {
                hasPasteboardImages = UIPasteboard.general.hasImages
            }
        }
        .onChange(of: trackedLibraryAssetIdentifiers) { _, identifiers in
            photosChangeCoalescer.updateTrackedAssetIdentifiers(identifiers)
        }
        .onDrop(of: [.fileURL, .folder, .image, .movie, JXLUTType.jpegXL], isTargeted: $dropTargeted, perform: receiveDrop)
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


    private var isEmptyHome: Bool {
        convertVM.queue.items.isEmpty && convertVM.readingCount == 0
    }

    private var narrow: some View {
        NavigationStack {
            ScrollView {
                top
                if isEmptyHome {
                    JXLEmptyLibrary(
                        convertVM: convertVM,
                        containerWidth: containerWidth,
                        availableHeight: convertVM.autoSummary.hasActivity ? 0 : safeViewportHeight,
                        choosePhotos: choosePhotos,
                        openFiles: openFiles
                    )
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
                                .modifier(JXLZoomTransitionSourceModifier(enabled: !reduceMotion, id: item.id, namespace: zoom))
                                .contextMenu { cellContextMenu(for: item) }
                                .accessibilityHint(Self.itemAccessibilityHint(for: item, defaultHint: String(localized: "Opens this photo.")))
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
                if !convertVM.queue.items.isEmpty {
                    JXLWebsiteLink()
                }
            }
            .scrollBounceBehavior(isEmptyHome ? .basedOnSize : .automatic)
            .accessibilityIdentifier("jxl-library-scroll")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(isEmptyHome ? .systemGroupedBackground : .systemBackground))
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
                                    .accessibilityHint(Self.itemAccessibilityHint(for: item, defaultHint: String(localized: "Shows this photo in the detail pane.")))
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


    private var showsBrief: Bool {
        let totals = JXLTotals(items: convertVM.queue.items)
        guard totals.waiting == 0 else { return false }
        return totals.converted > 0 || convertVM.autoSummary.hasActivity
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
            if item.convertedBackExtension == nil && !item.isAnimatedItem && item.outputExtension.lowercased() == "jxl" {
                Button("Save PNG", systemImage: "photo") {
                    convertVM.exportLosslessPNG(for: item)
                }
            }
        }
        Button("Image details", systemImage: "pencil") {
            detailsItem = item
        }
        if item.convertedBackExtension == nil && !item.isOpened {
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
            let skippedLine = convertVM.autoSummary.briefLine(deletesOriginals: convertVM.deleteVerifiedOriginals)
            let saveToPhotos: (() -> Void)? = unsavedToPhotosCount >= 2
                ? { Task { _ = await convertVM.saveAllCompletedToPhotos() } }
                : nil
            let saveAsZip: (() -> Void)? = exportableCount >= 2
                ? { Task { await convertVM.prepareAllFilesZipExportAsync() } }
                : nil
            if skippedLine != nil || saveToPhotos != nil || saveAsZip != nil {
                JXLBrief(
                    skippedLine: skippedLine,
                    isSavingAll: convertVM.isSavingAll,
                    saveAllToPhotos: saveToPhotos,
                    saveAllAsZip: saveAsZip
                )
                .frame(maxWidth: 600)
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .frame(maxWidth: .infinity)
                .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(.blurReplace))
            }
        }
        if convertVM.readingCount > 0 {
            HStack(spacing: 10) {
                ProgressView()
                Text("Reading \(convertVM.readingCount) photos")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                Button {
                    showingSettings = true
                } label: {
                    Label("Settings", systemImage: "slider.horizontal.3")
                        .labelStyle(.iconOnly)
                        .font(.subheadline.weight(.semibold))
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
                .hoverEffect(.highlight)
                .accessibilityLabel("Settings")
                .accessibilityHint("Edits size and quality choices for photos still downloading from iCloud.")
                .accessibilityIdentifier("jxl-reading-settings")

                if JXLTotals(items: convertVM.queue.items).waiting == 0 {
                    Button {
                        convertVM.cancelActiveImports()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Stop")
                    .accessibilityHint("Cancels reading the selected photos.")
                    .accessibilityIdentifier("jxl-reading-stop")
                }
            }
            .frame(maxWidth: 600)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-reading")
        }
    }

    @ToolbarContentBuilder private var libraryToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Button("Choose Photos", systemImage: "photo.on.rectangle", action: choosePhotos)
                Button("Open Files", systemImage: "folder", action: openFiles)
                if let pasteImages, hasPasteboardImages {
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
                            withAnimation(.smooth) { showingList.toggle() }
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

                let reconvertable = convertVM.queue.items.filter { $0.convertedBackExtension == nil && !$0.isOpened }.map(\.id)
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

    static func itemAccessibilityHint(for item: JXLQueueItem, defaultHint: String) -> String {
        if item.state == .failed {
            let reason = item.errorMessage.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Conversion failed.")
            return "\(reason) \(defaultHint)"
        }
        return defaultHint
    }

    private func receiveDrop(_ providers: [NSItemProvider]) -> Bool {
        guard let handleDroppedURLs, !providers.isEmpty else { return false }
        Task.immediate {
            let staged = await JXLDropStager.stageProviders(providers, allowVideo: true)
            if !staged.urls.isEmpty {
                handleDroppedURLs(staged.urls)
            } else {
                convertVM.statusMessage = JXLDropStager.emptyReason(String(localized: "No supported images found in selection."))
                convertVM.problem = convertVM.statusMessage
            }
        }
        return true
    }
}

private struct JXLZoomTransitionSourceModifier: ViewModifier {
    let enabled: Bool
    let id: String
    let namespace: Namespace.ID

    func body(content: Content) -> some View {
        if enabled {
            content.matchedTransitionSource(id: id, in: namespace)
        } else {
            content
        }
    }
}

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
        GlassEffectContainer(spacing: 8) {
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
                    .accessibilityLabel("Crop \(item.displayStem)")
                    .accessibilityHint("Opens crop and straighten for \(item.displayStem).")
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
                .accessibilityLabel("Edit details for \(item.displayStem)")
                .accessibilityHint("Edits file name, size, and location options for \(item.displayStem).")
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
                .accessibilityLabel("Remove \(item.displayStem)")
                .accessibilityHint("Removes \(item.displayStem) from the library.")
                .accessibilityIdentifier("jxl-thumb-remove")
            }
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
            JXLThumbnails.placeholderFillColor()
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let displayed {
                        Image(uiImage: displayed)
                            .resizable()
                            .scaledToFill()
                            .transition(reduceMotion ? .identity : .opacity)
                    } else {
                        Image(systemName: item.state == .failed ? "exclamationmark.triangle" : "photo")
                            .font(.title3)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                }
                .clipShape(.rect(cornerRadius: 16))
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(Color.accentColor, lineWidth: colorSchemeContrast == .increased ? 3.5 : 3)
                    } else {
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(
                                JXLThumbnails.borderColor(increasedContrast: colorSchemeContrast == .increased),
                                lineWidth: 1
                            )
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    badge
                        .padding(6)
                        .accessibilityHidden(true)
                }

            VStack(alignment: .leading, spacing: 2) {
                Text(item.effectiveOutputFilename)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                Text(JXLResultNotes.rowLine(for: item))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(item.state == .failed ? Color.red : Color.secondary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 4 : 1)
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
        .accessibilityElement(children: .combine)
        .accessibilityLabel(item.displayStem)
        .accessibilityValue(cellAccessibilityValue)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var cellAccessibilityValue: String {
        switch item.state {
        case .completed:
            if let backExt = item.convertedBackExtension {
                return backExt.uppercased()
            }
            if item.isVideoSource, let frames = item.mediaFrameCount, frames > 0 {
                return String(localized: "\(frames) frames")
            }
            if item.isOpened { return JXLWords.bytes(item.sourceBytes) }
            if let output = item.outputBytes {
                return JXLWords.change(from: item.sourceBytes, to: output)
            }
            return String(localized: "Converted")
        case .running:
            return String(localized: "Converting, \(Int((item.progress * 100).rounded())) percent")
        case .pending:
            return String(localized: "Waiting")
        case .failed:
            return String(localized: "Failed")
        case .canceled:
            return String(localized: "Canceled")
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
            } else if item.isVideoSource, let frames = item.mediaFrameCount, frames > 0 {
                Text("\(frames) f")
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .glassEffect(.regular, in: .capsule)
            } else if let output = item.outputBytes, !item.isOpened {
                Text(JXLWords.change(from: item.sourceBytes, to: output))
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .glassEffect(.regular, in: .capsule)
            }
        case .running:
            JXLProgressRing(progress: item.progress, scale: 0.4, size: 26)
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

struct JXLBrief: View {
    var skippedLine: String? = nil
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    var isSavingAll: Bool = false
    var saveAllToPhotos: (() -> Void)? = nil
    var saveAllAsZip: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let skippedLine {
                Text(skippedLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("jxl-brief-skipped")
            }
            if saveAllToPhotos != nil || saveAllAsZip != nil {
                GlassEffectContainer(spacing: 10) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { batchButtons }
                        VStack(alignment: .leading, spacing: 8) { batchButtons }
                    }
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
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .disabled(isSavingAll)
                .accessibilityHint("Saves all converted images to your Photos library.")
                .accessibilityIdentifier("jxl-save-all-photos")
        }
        if let saveAllAsZip {
            Button("Save All as ZIP", systemImage: "doc.zipper", action: saveAllAsZip)
                .buttonStyle(.glass)
                .controlSize(.small)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .accessibilityHint("Exports all converted files together as one ZIP archive.")
                .accessibilityIdentifier("jxl-save-all-zip")
        }
    }
}

struct JXLWebsiteLink: View {
    var verticalPadding: CGFloat = 24
    @State private var reporting = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) {
                siteLinks
                Text("\u{00B7}")
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
                feedbackControls
            }
            VStack(spacing: 10) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 20) { siteLinks }
                    VStack(spacing: 8) { siteLinks }
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { feedbackControls }
                    VStack(spacing: 6) { feedbackControls }
                }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.vertical, verticalPadding)
        .sheet(isPresented: $reporting) { JXLFeedbackSheet() }
    }

    @ViewBuilder private var siteLinks: some View {
        if let websiteURL = URL(string: "https://rapier.website/jxl") {
            Link("Website", destination: websiteURL)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .accessibilityHint("Opens the JPEG XL project page in your browser.")
                .accessibilityIdentifier("jxl-website")
        }
        if let privacyURL = URL(string: "https://rapier.website/privacy") {
            Link("Privacy Policy", destination: privacyURL)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .accessibilityHint("Opens the privacy policy in your browser.")
                .accessibilityIdentifier("jxl-privacy")
        }
    }

    @ViewBuilder private var feedbackControls: some View {
        Text("Feedback")
        Button("Report") { reporting = true }
            .buttonStyle(.glass)
            .controlSize(.small)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .accessibilityLabel("Report feedback")
            .accessibilityHint("Opens a sheet to draft a problem report or idea.")
            .accessibilityIdentifier("jxl-feedback")
    }
}

public enum JXLHomeLayoutMetrics {
    public static let regularMinContainerWidth: CGFloat = 680
    public static let regularMaxColumnWidth: CGFloat = 520
    public static let regularGridSpacing: CGFloat = 16
    public static let regularTileMinHeight: CGFloat = 160
    public static let regularChromeAllowance: CGFloat = 120

    public static func usesRegularHome(
        isRegularHorizontalSizeClass: Bool,
        containerWidth: CGFloat,
        isAccessibilityDynamicType: Bool
    ) -> Bool {
        isRegularHorizontalSizeClass
            && containerWidth >= regularMinContainerWidth
            && !isAccessibilityDynamicType
    }

    public static func columnMaxWidth(
        usesRegularHome: Bool,
        isAccessibilityDynamicType: Bool,
        isCompactVerticalSizeClass: Bool
    ) -> CGFloat {
        if usesRegularHome {
            return regularMaxColumnWidth
        }
        if isAccessibilityDynamicType {
            return 640
        }
        return isCompactVerticalSizeClass ? 560 : 480
    }

    public static let regularCollapsedStageHeight: CGFloat = 396
    public static let regularMaxTopOffset: CGFloat = 136

    public static func regularCardWidth(columnWidth: CGFloat = regularMaxColumnWidth) -> CGFloat {
        max(0, (columnWidth - regularGridSpacing) * 0.5)
    }

    public static func regularTopOffset(effectiveAvailableHeight: CGFloat) -> CGFloat {
        guard effectiveAvailableHeight >= 440 else { return 20 }
        let centered = floor((effectiveAvailableHeight - regularCollapsedStageHeight) * 0.35)
        return min(regularMaxTopOffset, max(24, centered))
    }
}

struct JXLEmptyLibrary: View {
    var convertVM: JXLConvertViewModel
    var containerWidth: CGFloat = 393
    var availableHeight: CGFloat = 0
    let choosePhotos: () -> Void
    let openFiles: () -> Void

    @Namespace private var glass
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @State private var showingAdvanced = false

    private var usesRegularHome: Bool {
        horizontalSizeClass == .regular
            && containerWidth >= 680
            && !dynamicTypeSize.isAccessibilitySize
    }

    private var stageMaxWidth: CGFloat {
        JXLHomeLayoutMetrics.columnMaxWidth(
            usesRegularHome: usesRegularHome,
            isAccessibilityDynamicType: dynamicTypeSize.isAccessibilitySize,
            isCompactVerticalSizeClass: verticalSizeClass == .compact
        )
    }

    private var horizontalMargin: CGFloat {
        usesRegularHome ? 32 : 20
    }

    private var gridSpacing: CGFloat {
        usesRegularHome ? JXLHomeLayoutMetrics.regularGridSpacing : 12
    }

    private var tileMinHeight: CGFloat {
        if usesRegularHome {
            return JXLHomeLayoutMetrics.regularTileMinHeight
        }
        return verticalSizeClass == .compact ? 118 : 148
    }

    private var effectiveAvailableHeight: CGFloat {
        guard availableHeight > 0 else { return 0 }
        if usesRegularHome {
            return max(0, availableHeight - JXLHomeLayoutMetrics.regularChromeAllowance)
        }
        return availableHeight
    }

    private var tileLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: gridSpacing))
            : AnyLayout(HStackLayout(spacing: gridSpacing))
    }

    private var usesSideBySideIntakeButtons: Bool {
        !dynamicTypeSize.isAccessibilitySize && (usesRegularHome || verticalSizeClass == .compact)
    }

    private var intakeLayout: AnyLayout {
        usesSideBySideIntakeButtons
            ? AnyLayout(HStackLayout(spacing: gridSpacing))
            : AnyLayout(VStackLayout(spacing: 12))
    }

    private var stageTopOffset: CGFloat {
        if usesRegularHome {
            return JXLHomeLayoutMetrics.regularTopOffset(effectiveAvailableHeight: effectiveAvailableHeight)
        }
        return 12
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: usesRegularHome ? 20 : 16) {
                modeChoices
                intakeButtons
                advancedDisclosure
            }
            .frame(maxWidth: stageMaxWidth)
            .padding(.top, stageTopOffset)

            Spacer(minLength: 20)

            JXLWebsiteLink(verticalPadding: 12)
                .frame(maxWidth: stageMaxWidth)
        }
        .padding(.horizontal, horizontalMargin)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, minHeight: effectiveAvailableHeight > 0 ? effectiveAvailableHeight : nil)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-home-screen")
    }

    private var modeChoices: some View {
        GlassEffectContainer(spacing: gridSpacing) {
            tileLayout {
                ForEach(JXLConvertMode.allCases) { choice in
                    JXLModeTile(
                        mode: choice,
                        selected: convertVM.mode == choice,
                        tilePadding: usesRegularHome ? 20 : 16,
                        minHeight: tileMinHeight,
                        identifierPrefix: "jxl-home-mode"
                    )
                    .glassEffectID(choice, in: glass)
                    .onTapGesture {
                        selectModeChoice(choice)
                    }
                    .accessibilityAction {
                        selectModeChoice(choice)
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .sensoryFeedback(.selection, trigger: convertVM.mode)
    }

    private var intakeButtons: some View {
        GlassEffectContainer(spacing: gridSpacing) {
            intakeLayout {
                Button(action: choosePhotos) {
                    Label("Choose Photos", systemImage: "photo.on.rectangle")
                        .font(.headline)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.capsule)
                .hoverEffect(.highlight)
                .accessibilityLabel("Choose Photos")
                .accessibilityHint("Picks photos from your Photos library to convert.")

                Button(action: openFiles) {
                    Label("Open Files", systemImage: "folder")
                        .font(.headline)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.capsule)
                .hoverEffect(.highlight)
                .accessibilityLabel("Open Files")
                .accessibilityHint("Picks images or folders from Files to convert or view.")
            }
            .controlSize(.large)
        }
    }

    private var advancedDisclosure: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                if reduceMotion {
                    showingAdvanced.toggle()
                } else {
                    withAnimation(.snappy(duration: 0.28)) {
                        showingAdvanced.toggle()
                    }
                }
            } label: {
                HStack(spacing: 10) {
                    if dynamicTypeSize.isAccessibilitySize, !showingAdvanced, let summary = convertVM.advancedSummary {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Advanced")
                                .font(.headline)
                                .foregroundStyle(.primary)
                            Text(summary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        Spacer(minLength: 8)
                    } else {
                        Text("Advanced")
                            .font(.headline)
                            .foregroundStyle(.primary)
                            .layoutPriority(1)
                        Spacer(minLength: 8)
                        if !showingAdvanced, let summary = convertVM.advancedSummary {
                            Text(summary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(showingAdvanced ? 90 : 0))
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 15)
                .frame(maxWidth: .infinity, minHeight: 52)
                .contentShape(.rect(cornerRadius: 20))
            }
            .buttonStyle(.plain)
            .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 20))
            .overlay {
                if colorSchemeContrast == .increased {
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                }
            }
            .hoverEffect(.highlight)
            .accessibilityIdentifier("jxl-home-advanced")
            .accessibilityValue(showingAdvanced ? "Expanded" : "Collapsed")
            .accessibilityHint("Shows or hides quality, effort, size limit, scale, location, progressive, and automatic conversion settings.")

            if showingAdvanced {
                JXLConverterSettingsCard(
                    convertVM: convertVM,
                    identifierPrefix: "jxl-home",
                    usesGroupedSurface: true
                )
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    private func selectModeChoice(_ choice: JXLConvertMode) {
        if reduceMotion {
            convertVM.selectMode(choice)
        } else {
            withAnimation(.spring(duration: 0.3)) {
                convertVM.selectMode(choice)
            }
        }
    }
}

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
    private var notificationTokens: [JXLNotificationToken] = []
    private var pendingSync = false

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
            notificationTokens.append(JXLNotificationToken(center: center, observer: token))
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
        if !pendingSync {
            pendingSync = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.pendingSync = false
                self.syncBarHitTargetsNow()
            }
        }
        for delay in settledDelays {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(delay))
                self?.syncBarHitTargetsNow()
            }
        }
    }

    fileprivate func syncBarHitTargetsNow() {
        if let navBar = resolveNavigationBar() {
            attachObserverIfNeeded(to: navBar)
            if navBar.window != nil, !navBar.isHidden, navBar.alpha > 0.01 {
                Self.applyMinimumAccessibilityFrames(in: navBar, rootBar: navBar)
            }
        }
        if let bottomBar = resolveBottomToolbar(),
           bottomBar.window != nil,
           !bottomBar.isHidden,
           bottomBar.alpha > 0.01 {
            Self.applyMinimumAccessibilityFrames(in: bottomBar, rootBar: bottomBar)
        }
    }

    private func resolveBottomToolbar() -> UIToolbar? {
        if let bar = navigationController?.toolbar {
            return bar
        }
        var responder: UIResponder? = view
        while let current = responder {
            if let vc = current as? UIViewController, let bar = vc.navigationController?.toolbar {
                return bar
            }
            if let nav = current as? UINavigationController {
                return nav.toolbar
            }
            responder = current.next
        }
        return nil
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

    static func applyMinimumAccessibilityFrames(in current: UIView, rootBar: UIView) {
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
            let target = UIAccessibility.convertToScreenCoordinates(expanded, in: current)
            if !current.accessibilityFrame.equalTo(target) {
                current.accessibilityFrame = target
            }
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
