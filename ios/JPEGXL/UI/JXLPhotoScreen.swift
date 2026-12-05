// SPDX-License-Identifier: MIT
// One photo, full screen. When it is done, the picture shown is the JPEG XL file itself, decoded by iOS. A tap hides the
// chrome. The loupe shows the pixels up close. The bottom bar carries the size change, Share and Save.
import SwiftUI
import UIKit

struct JXLPhotoScreen: View {
    private enum DecodeResult {
        case loaded(path: String, media: JXLViewedMedia)
        case failed(path: String)
    }

    @ObservedObject var convertVM: PlaceholderConvertViewModel
    let itemID: String
    var onReconvert: ((JXLQueueItem) -> Void)? = nil
    /// False beside the library on iPad, where this screen is always shown.
    var hidesTabBar = true

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var decodeResult: DecodeResult?
    @State private var placeholder: UIImage?
    @State private var chromeHidden = false
    @State private var loupeOn = false
    @State private var loupePoint: CGPoint?
    @State private var showingInfo = false
    @State private var showingRenameAlert = false
    @State private var renameDraft = ""
    @State private var saved = 0
    @State private var saving = false
    @State private var savedToPhotos = false
    @State private var activePlaybackImage: UIImage?

    private var item: JXLQueueItem? {
        convertVM.queue.items.first { $0.id == itemID }
    }

    private var showingOutput: Bool {
        item?.state == .completed && item?.outputFilePath != nil
    }

    private var shownPath: String? {
        guard let item else { return nil }
        if item.state == .completed, let output = item.outputFilePath { return output }
        return item.sourceFilePath
    }

    private var loadedMedia: JXLViewedMedia? {
        guard let path = shownPath,
              case .loaded(let loadedPath, let media) = decodeResult,
              loadedPath == path else { return nil }
        return media
    }

    private var decodedImage: UIImage? {
        guard let media = loadedMedia else { return nil }
        return activePlaybackImage ?? media.primaryImage
    }

    private var decodeFailed: Bool {
        guard let path = shownPath,
              case .failed(let failedPath) = decodeResult,
              failedPath == path else { return false }
        return true
    }

    private var displayedImage: UIImage? {
        if let decodedImage { return decodedImage }
        // Only the original view borrows the grid thumbnail while decoding; never show the original as the JPEG XL result.
        if !showingOutput && !decodeFailed { return placeholder }
        return nil
    }

    var body: some View {
        GeometryReader { geometry in
            let shown = displayedImage
            let frame = fittedFrame(for: shown?.size ?? .zero, in: geometry.size)
            ZStack {
                (chromeHidden ? Color.black : Color(.systemBackground))
                    .ignoresSafeArea()
                if let shown {
                    JXLMediaDisplaySurface(
                        media: loadedMedia,
                        fallbackImage: shown,
                        fittedFrame: frame,
                        chromeHidden: chromeHidden,
                        activeImageBinding: $activePlaybackImage
                    )
                    if loupeOn, let decodedImage {
                        JXLLoupe(image: decodedImage, imageFrame: frame,
                                 point: loupePoint ?? CGPoint(x: frame.midX, y: frame.midY),
                                 caption: loupeCaption)
                            .allowsHitTesting(false)
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.6).combined(with: .opacity))
                    }
                } else if decodeFailed {
                    Text(showingOutput ? "Couldn\u{2019}t decode this JPEG XL file." : "Couldn\u{2019}t decode this photo.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                        .accessibilityIdentifier("jxl-photo-decode-failed")
                } else {
                    VStack(spacing: 12) {
                        ProgressView()
                        if showingOutput {
                            Text("Decoding JPEG XL")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("jxl-photo-decoding")
                }
            }
            .contentShape(Rectangle())
            .onTapGesture {
                guard !loupeOn, displayedImage != nil else { return }
                toggleChromeVisibility()
            }
            .gesture(
                DragGesture(minimumDistance: 0).onChanged { value in
                    loupePoint = CGPoint(x: min(max(value.location.x, frame.minX), frame.maxX),
                                         y: min(max(value.location.y, frame.minY), frame.maxY))
                },
                including: loupeOn ? .all : .subviews
            )
            .accessibilityAction(named: chromeHidden ? "Show controls" : "Hide controls") {
                guard !loupeOn, displayedImage != nil else { return }
                toggleChromeVisibility()
            }
            .accessibilityAction(named: "Move loupe left") {
                nudgeLoupe(dx: -frame.width * 0.12, dy: 0, in: frame)
            }
            .accessibilityAction(named: "Move loupe right") {
                nudgeLoupe(dx: frame.width * 0.12, dy: 0, in: frame)
            }
            .accessibilityAction(named: "Move loupe up") {
                nudgeLoupe(dx: 0, dy: -frame.height * 0.12, in: frame)
            }
            .accessibilityAction(named: "Move loupe down") {
                nudgeLoupe(dx: 0, dy: frame.height * 0.12, in: frame)
            }
        }
        .ignoresSafeArea(edges: chromeHidden ? .all : [])
        .navigationTitle(item?.displayStem ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(hidesTabBar || chromeHidden ? .hidden : .automatic, for: .tabBar)
        .toolbarVisibility(chromeHidden ? .hidden : .visible, for: .navigationBar, .bottomBar)
        .statusBarHidden(chromeHidden)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Info", systemImage: "info.circle") { showingInfo = true }
                    .accessibilityHint("Shows image dimensions, file size, and name options.")
                    .accessibilityIdentifier("jxl-info")
                if let item {
                    Menu {
                        if item.state == .completed {
                            Button("Save to Files", systemImage: "folder") {
                                convertVM.prepareFilesExport(for: item)
                            }
                            if item.canRestoreJPEG {
                                Button("Restore Original JPEG", systemImage: "arrow.uturn.backward") {
                                    convertVM.restoreOriginalJPEG(for: item)
                                }
                            }
                        }
                        Button("Rename", systemImage: "pencil") {
                            renameDraft = item.displayStem
                            showingRenameAlert = true
                        }
                        if item.convertedBackExtension == nil, let onReconvert {
                            Button("Convert Again", systemImage: "slider.horizontal.3") {
                                onReconvert(item)
                            }
                        }
                        Section {
                            Button("Remove", systemImage: "trash", role: .destructive) {
                                convertVM.queue.remove(id: item.id)
                                dismiss()
                            }
                        }
                    } label: {
                        Label("More", systemImage: "ellipsis.circle")
                    }
                    .accessibilityHint("Shows save to Files, rename, reconvert, and remove actions.")
                    .accessibilityIdentifier("jxl-photo-more")
                }
            }
            ToolbarItem(placement: .bottomBar) {
                if let outputURL {
                    ShareLink(item: outputURL) {
                        Label("Share", systemImage: "square.and.arrow.up")
                    }
                    .accessibilityHint("Shares this converted JPEG XL file.")
                }
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                sizeLine
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItemGroup(placement: .bottomBar) {
                Button {
                    if reduceMotion {
                        loupeOn.toggle()
                    } else {
                        withAnimation(.spring(duration: 0.35)) { loupeOn.toggle() }
                    }
                } label: {
                    Label("Loupe", systemImage: loupeOn ? "plus.magnifyingglass" : "magnifyingglass")
                }
                .disabled(decodedImage == nil)
                .accessibilityValue(loupeOn ? "On" : "Off")
                .accessibilityHint("Magnifies pixels to four times their size.")
                .accessibilityIdentifier("jxl-loupe")
                .sensoryFeedback(.selection, trigger: loupeOn)
                Button {
                    guard let item, !saving else { return }
                    saving = true
                    Task {
                        // The tick and the tap wait until Photos has the file. A failure is told by the root's alert.
                        if await convertVM.saveToPhotos(item) {
                            saved += 1
                            savedToPhotos = true
                        }
                        saving = false
                    }
                } label: {
                    Label("Save to Photos", systemImage: savedToPhotos ? "checkmark" : "square.and.arrow.down")
                        .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
                }
                .disabled(item?.state != .completed || saving || savedToPhotos)
                .accessibilityValue(savedToPhotos ? "Saved" : "")
                .accessibilityHint("Saves this converted image to your Photos library.")
                .sensoryFeedback(.success, trigger: saved)
            }
        }
        .sheet(isPresented: $showingInfo) {
            if let item {
                JXLInfoSheet(
                    convertVM: convertVM,
                    item: item,
                    pixelSize: loadedMedia.map { CGSize(width: $0.pixelWidth, height: $0.pixelHeight) } ?? (decodedImage?.size ?? .zero),
                    media: loadedMedia
                )
            }
        }
        .alert("Rename Photo", isPresented: $showingRenameAlert) {
            TextField("Name", text: $renameDraft)
            Button("Save") {
                convertVM.queue.rename(id: itemID, to: renameDraft)
            }
            Button("Cancel", role: .cancel) {}
        }
        .task(id: shownPath) {
            guard let path = shownPath else { return }
            let isOutput = showingOutput
            loupeOn = false
            if isOutput {
                placeholder = nil
            } else if placeholder == nil, let source = item?.sourceFilePath {
                placeholder = await JXLThumbnails.shared.load(path: source, maxPixel: 480)
            }
            activePlaybackImage = nil
            // Decoded off the main thread with animated JPEG XL and HDR (EDR) support.
            let loaded = await JXLMediaViewerLoader.load(atPath: path)
            guard !Task.isCancelled else { return }
            if let loaded {
                decodeResult = .loaded(path: path, media: loaded)
            } else {
                chromeHidden = false
                decodeResult = .failed(path: path)
            }
        }
    }

    private func toggleChromeVisibility() {
        if reduceMotion {
            chromeHidden.toggle()
        } else {
            withAnimation(.easeInOut(duration: 0.2)) { chromeHidden.toggle() }
        }
    }

    private func nudgeLoupe(dx: CGFloat, dy: CGFloat, in frame: CGRect) {
        guard loupeOn, frame.width > 0, frame.height > 0 else { return }
        let base = loupePoint ?? CGPoint(x: frame.midX, y: frame.midY)
        loupePoint = CGPoint(
            x: min(max(base.x + dx, frame.minX), frame.maxX),
            y: min(max(base.y + dy, frame.minY), frame.maxY)
        )
    }

    private var outputURL: URL? {
        guard let item, item.state == .completed, let path = item.outputFilePath else { return nil }
        return URL(fileURLWithPath: path)
    }

    private var loupeCaption: String {
        guard let item, item.state == .completed else { return "Original" }
        if item.convertedBackExtension == "jpg" { return "Restored JPEG" }
        if item.convertedBackExtension == "png" { return "PNG" }
        return (item.keptKind == .jpegBytes || item.keptKind == .pixels || item.options.fidelity == .exact)
            ? "JPEG XL, every pixel"
            : "JPEG XL"
    }

    @ViewBuilder private var sizeLine: some View {
        if let item, let output = item.outputBytes, item.state == .completed {
            VStack(spacing: 0) {
                Text("\(JXLWords.bytes(item.sourceBytes)) \u{2192} \(JXLWords.bytes(output))")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                Text(JXLWords.change(from: item.sourceBytes, to: output))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .fixedSize()
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("jxl-size")
        } else if let item {
            Text(item.state == .running ? "Converting"
                 : item.state == .failed ? "Couldn\u{2019}t convert"
                 : JXLWords.bytes(item.sourceBytes))
                .font(.footnote.weight(.semibold))
                .fixedSize()
        }
    }

    private func fittedFrame(for imageSize: CGSize, in container: CGSize) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0, container.width > 0, container.height > 0 else {
            return CGRect(origin: .zero, size: container)
        }
        let scale = min(container.width / imageSize.width, container.height / imageSize.height)
        let size = CGSize(width: imageSize.width * scale, height: imageSize.height * scale)
        return CGRect(x: (container.width - size.width) / 2, y: (container.height - size.height) / 2,
                      width: size.width, height: size.height)
    }
}

/// A round loupe that floats above the finger and shows the photo at four times its size.
struct JXLLoupe: View {
    let image: UIImage
    let imageFrame: CGRect
    let point: CGPoint
    let caption: String

    private let diameter: CGFloat = 156
    private let zoom: CGFloat = 4

    var body: some View {
        let local = CGPoint(x: point.x - imageFrame.minX, y: point.y - imageFrame.minY)
        VStack(spacing: 8) {
            Image(uiImage: image)
                .resizable()
                .allowedDynamicRange(.high)
                .interpolation(.none)
                .frame(width: imageFrame.width * zoom, height: imageFrame.height * zoom)
                .offset(x: diameter / 2 - local.x * zoom, y: diameter / 2 - local.y * zoom)
                .frame(width: diameter, height: diameter, alignment: .topLeading)
                .clipShape(Circle())
                .overlay(Circle().strokeBorder(.white.opacity(0.85), lineWidth: 2.5))
                .shadow(color: .black.opacity(0.25), radius: 16, y: 6)
            Text(caption)
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .glassEffect(.regular, in: .capsule)
        }
        .position(x: point.x, y: max(point.y - diameter * 0.85, diameter / 2 + 8))
        .accessibilityIdentifier("jxl-loupe-view")
    }
}

/// What JPEG XL did to this photo, in a system list, with an editable name and restore/export actions.
struct JXLInfoSheet: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel
    let item: JXLQueueItem
    let pixelSize: CGSize
    var media: JXLViewedMedia? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var editedStem: String

    init(convertVM: PlaceholderConvertViewModel, item: JXLQueueItem, pixelSize: CGSize, media: JXLViewedMedia? = nil) {
        self.convertVM = convertVM
        self.item = item
        self.pixelSize = pixelSize
        self.media = media
        _editedStem = State(initialValue: item.displayStem)
    }

    private var resolvedWidth: Int {
        item.outputWidth ?? Int(pixelSize.width)
    }

    private var resolvedHeight: Int {
        item.outputHeight ?? Int(pixelSize.height)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("Name") {
                        TextField("Name", text: $editedStem)
                            .multilineTextAlignment(.trailing)
                            .submitLabel(.done)
                            .onSubmit {
                                convertVM.queue.rename(id: item.id, to: editedStem)
                            }
                            .accessibilityLabel("Name")
                            .accessibilityHint("Edits the output file name.")
                            .accessibilityIdentifier("jxl-info-name")
                    }
                    LabeledContent("Original", value: "\(JXLWords.kind(item.filename)), \(JXLWords.bytes(item.sourceBytes))")
                    if let output = item.outputBytes {
                        let outputLabel = item.convertedBackExtension == "jpg"
                            ? "Restored JPEG"
                            : (item.convertedBackExtension == "png" ? "PNG" : "JPEG XL")
                        LabeledContent(outputLabel, value: JXLWords.bytes(output))
                        if item.convertedBackExtension == nil {
                            LabeledContent("Change", value: JXLWords.change(from: item.sourceBytes, to: output))
                            LabeledContent("Kept", value: keptWords)
                        }
                    }
                    if resolvedWidth > 0 && resolvedHeight > 0 {
                        HStack {
                            Text("Size")
                            Spacer()
                            Text("\(resolvedWidth) \u{00D7} \(resolvedHeight)")
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("jxl-info-dimensions")
                        }
                        .accessibilityElement(children: .contain)
                    }
                    if item.locationRemoved {
                        LabeledContent("Location", value: "Removed")
                            .accessibilityIdentifier("jxl-info-location-removed")
                    }
                    if let media, media.isAnimated {
                        LabeledContent("Frames", value: "\(media.frameCount)")
                    }
                    if let media, media.isHDR {
                        LabeledContent("Dynamic Range", value: "HDR")
                    }
                }

                if item.state == .completed {
                    Section {
                        Button("Save to Files", systemImage: "folder") {
                            convertVM.queue.rename(id: item.id, to: editedStem)
                            dismiss()
                            if let updated = convertVM.queue.items.first(where: { $0.id == item.id }) {
                                convertVM.prepareFilesExport(for: updated)
                            }
                        }
                        .accessibilityHint("Exports this converted file to the Files app.")
                        if item.canRestoreJPEG {
                            Button("Restore Original JPEG", systemImage: "arrow.uturn.backward") {
                                convertVM.queue.rename(id: item.id, to: editedStem)
                                dismiss()
                                if let updated = convertVM.queue.items.first(where: { $0.id == item.id }) {
                                    convertVM.restoreOriginalJPEG(for: updated)
                                }
                            }
                            .accessibilityHint("Reconstructs the original JPEG file from this lossless JPEG XL.")
                            .accessibilityIdentifier("jxl-info-restore-jpeg")
                        }
                    }
                }

                if let error = item.errorMessage {
                    Section("Problem") {
                        Text(error).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Info")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        convertVM.queue.rename(id: item.id, to: editedStem)
                        dismiss()
                    }
                    .accessibilityHint("Saves any name change and closes Info.")
                    .accessibilityIdentifier("jxl-info-done")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var keptWords: String {
        if item.keptKind == .jpegBytes {
            return "Restores your JPEG"
        }
        if item.keptKind == .pixels || item.options.fidelity == .exact {
            return "Every pixel"
        }
        return "The look"
    }
}
