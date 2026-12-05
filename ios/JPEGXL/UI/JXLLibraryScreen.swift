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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selection: String?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var showingList = false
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

    var body: some View {
        Group {
            // Wide (iPad, an open Duo) with photos: the library and the chosen photo side by side. Otherwise one column.
            if horizontalSizeClass == .regular && !convertVM.queue.items.isEmpty {
                wide
            } else {
                narrow
            }
        }
        .onDrop(of: [.fileURL, .image], isTargeted: $dropTargeted, perform: receiveDrop)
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
    }

    // MARK: Narrow

    private var narrow: some View {
        NavigationStack {
            ScrollView {
                top
                if showingList {
                    JXLResultsListView(
                        convertVM: convertVM,
                        wide: false,
                        selectedID: nil,
                        onSelectWide: { _ in },
                        onReconvertItem: { item in reconvertIDs?([item.id]) },
                        onEditDetails: { detailsItem = $0 },
                        onCropItem: { croppingItem = $0 }
                    )
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: horizontalSizeClass == .regular ? 184 : 156), spacing: 10)],
                              spacing: 12) {
                        ForEach(convertVM.queue.items) { item in
                            ZStack(alignment: .top) {
                                NavigationLink(value: item.id) {
                                    JXLLibraryCell(item: item, selected: false)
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
                        }
                    }
                    .padding(.horizontal, 12)
                }
                // Under the photos once there are some; an empty library carries it under the invitation.
                if !convertVM.queue.items.isEmpty {
                    JXLWebsiteLink()
                }
            }
            .overlay {
                if convertVM.queue.items.isEmpty && convertVM.readingCount == 0 {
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
            .animation(reduceMotion ? nil : .smooth, value: finished)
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
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 152), spacing: 10)], spacing: 12) {
                            ForEach(convertVM.queue.items) { item in
                                ZStack(alignment: .top) {
                                    Button {
                                        selection = item.id
                                    } label: {
                                        JXLLibraryCell(item: item, selected: item.id == shownID)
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
                            }
                        }
                        .padding(.horizontal, 12)
                    }
                }
                .sensoryFeedback(.selection, trigger: selection)
                JXLWebsiteLink()
            }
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
                    .id(id)
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onAppear { photoOpen = true }
        .onDisappear { photoOpen = false }
    }

    // MARK: Shared

    private var finished: Bool {
        let totals = JXLTotals(items: convertVM.queue.items)
        return totals.converted > 0 && totals.waiting == 0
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
            Button("Save to Photos", systemImage: "square.and.arrow.down") {
                convertVM.saveCompletedItemToPhotos(item)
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
        if finished {
            JXLBrief(
                totals: JXLTotals(items: convertVM.queue.items),
                isSavingAll: convertVM.isSavingAll,
                saveAllToPhotos: { Task { _ = await convertVM.saveAllCompletedToPhotos() } },
                saveAllAsZip: { convertVM.prepareAllFilesZipExport() }
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
            .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(.blurReplace))
        }
        if convertVM.readingCount > 0 {
            // Between Convert and the first square, the originals are still coming out of Photos.
            HStack(spacing: 10) {
                ProgressView()
                Text("Reading \(JXLWords.photos(convertVM.readingCount))")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 16)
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
                            withAnimation(.smooth) { showingList.toggle() }
                        }
                    }
                    .accessibilityIdentifier("jxl-toggle-list")
                }

                let completedCount = convertVM.queue.items.filter { $0.state == .completed && $0.outputFilePath != nil }.count
                if completedCount > 0 {
                    Section {
                        Button("Save All to Photos", systemImage: "square.and.arrow.down.on.square") {
                            Task { _ = await convertVM.saveAllCompletedToPhotos() }
                        }
                        Button("Save All as ZIP", systemImage: "doc.zipper") {
                            convertVM.prepareAllFilesZipExport()
                        }
                    }
                }

                let reconvertable = convertVM.queue.items.filter { $0.convertedBackExtension == nil }.map(\.id)
                if !reconvertable.isEmpty, let reconvertIDs {
                    Button("Convert Again", systemImage: "slider.horizontal.3") {
                        reconvertIDs(reconvertable)
                    }
                }

                Button("About JPEG XL", systemImage: "info.circle") {
                    showingAbout = true
                }

                if !convertVM.queue.items.isEmpty {
                    Section {
                        Button("Clear Finished", systemImage: "trash", role: .destructive) {
                            if reduceMotion {
                                convertVM.queue.clearFinished()
                            } else {
                                withAnimation(.smooth) { convertVM.queue.clearFinished() }
                            }
                        }
                    }
                }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            .accessibilityHint("Shows view, batch save, reconvert, about, and clear options.")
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
            let copied: URL? = await withCheckedContinuation { cont in
                _ = provider.loadFileRepresentation(forTypeIdentifier: typeId) { tempURL, _ in
                    guard let tempURL else {
                        cont.resume(returning: nil)
                        return
                    }
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(typeId)?.preferredFilenameExtension ?? "png")
                        : tempURL.pathExtension
                    let stem = (suggested as NSString).deletingPathExtension
                    let clean = JXLSharedContainer.sanitizeFilename("\(stem.isEmpty ? "Dropped-\(index + 1)" : stem).\(ext)")
                    let dst = directory.appendingPathComponent(clean, isDirectory: false)
                    try? FileManager.default.removeItem(at: dst)
                    if (try? FileManager.default.copyItem(at: tempURL, to: dst)) != nil {
                        cont.resume(returning: dst)
                    } else {
                        cont.resume(returning: nil)
                    }
                }
            }
            if let copied { return copied }
        }

        if provider.canLoadObject(ofClass: UIImage.self) {
            return await withCheckedContinuation { cont in
                _ = provider.loadObject(ofClass: UIImage.self) { obj, _ in
                    guard let image = obj as? UIImage, let png = image.pngData() else {
                        cont.resume(returning: nil)
                        return
                    }
                    let dst = directory.appendingPathComponent("Dropped-\(index + 1).png", isDirectory: false)
                    if (try? png.write(to: dst, options: .atomic)) != nil {
                        cont.resume(returning: dst)
                    } else {
                        cont.resume(returning: nil)
                    }
                }
            }
        }
        return nil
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
                .accessibilityLabel("Crop \(item.filename)")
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
            .accessibilityLabel("Edit details for \(item.filename)")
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
            .accessibilityLabel("Remove \(item.filename)")
            .accessibilityIdentifier("jxl-thumb-remove")
        }
        .padding(.horizontal, 4)
        .padding(.top, 4)
    }
}

struct JXLLibraryCell: View {
    let item: JXLQueueItem
    let selected: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var image: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Color(.secondarySystemFill)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .transition(.opacity)
                    }
                }
                .clipShape(.rect(cornerRadius: 16))
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(Color.accentColor, lineWidth: 3)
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
                    .lineLimit(1)
                Text(JXLResultNotes.rowLine(for: item))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(item.state == .failed ? Color.red : Color.secondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 2)
        }
        .contentShape(Rectangle())
        .task(id: "\(item.sourceFilePath)#\(item.options.crop?.cacheKey ?? "full")") {
            let loaded = await JXLThumbnails.shared.load(path: item.sourceFilePath, maxPixel: 480, crop: item.options.crop)
            if reduceMotion {
                image = loaded
            } else {
                withAnimation(.easeOut(duration: 0.2)) { image = loaded }
            }
        }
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

/// A short brief at the top of the library, in the app's own voice, with Save All actions.
struct JXLBrief: View {
    let totals: JXLTotals
    var isSavingAll: Bool = false
    var saveAllToPhotos: (() -> Void)? = nil
    var saveAllAsZip: (() -> Void)? = nil

    private var title: String {
        totals.savedBytes > 0
            ? "\(JXLWords.bytes(totals.savedBytes)) saved"
            : "\(JXLWords.photos(totals.converted)) converted"
    }

    private var detail: String? {
        let exact: String? = totals.allExact ? "No pixels changed." : nil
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
            HStack(spacing: 20) {
                Link("Website", destination: URL(string: "https://rapier.website/jxl")!)
                    .accessibilityHint("Opens the JPEG XL project page in your browser.")
                    .accessibilityIdentifier("jxl-website")
                Link("Privacy Policy", destination: URL(string: "https://rapier.website/privacy")!)
                    .accessibilityHint("Opens the privacy policy in your browser.")
                    .accessibilityIdentifier("jxl-privacy")
            }
            // Feedback opens the person's browser with the report; the app itself sends nothing.
            HStack(spacing: 12) {
                Text("Feedback")
                Button("Report") { reporting = true }
                    .buttonStyle(.glass)
                    .controlSize(.small)
                    .accessibilityLabel("Report feedback")
                    .accessibilityHint("Opens a sheet to draft a problem report or idea.")
                    .accessibilityIdentifier("jxl-feedback")
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.vertical, 24)
        .sheet(isPresented: $reporting) { JXLFeedbackSheet() }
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
