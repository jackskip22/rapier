// SPDX-License-Identifier: MIT
import ImageIO
import SwiftUI
import UIKit

private let originalPicture = String(localized: "Original picture", defaultValue: "Original", comment: "The picture as it was before it was converted. Not the choice of a size.")

struct JXLPhotoScreen: View {

    private enum DecodeResult {
        case loaded(path: String, media: JXLViewedMedia)
        case failed(path: String)
    }

    var convertVM: JXLConvertViewModel
    let itemID: String
    var onReconvert: ((JXLQueueItem) -> Void)? = nil
    var hidesTabBar = true

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var decodeResult: DecodeResult?
    @State private var originalComparisonMedia: JXLViewedMedia?
    @State private var showingOriginalComparison = false
    @State private var placeholder: UIImage?
    @State private var chromeHidden = false
    @State private var loupeOn = false
    @State private var loupePoint: CGPoint?
    @State private var zoomScale: CGFloat = 1.0
    @State private var committedZoomScale: CGFloat = 1.0
    #if DEBUG
    @State private var pinchDebugLog = ""
    #endif
    @State private var panOffset: CGSize = .zero
    @State private var committedPanOffset: CGSize = .zero
    fileprivate enum InfoDismissAction {
        case saveToFiles(String)
        case restoreOriginalJPEG(String)
        case exportLosslessPNG(String)
    }

    @State private var showingInfo = false
    @State private var pendingInfoDismissAction: InfoDismissAction?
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

    private var canCompareWithOriginal: Bool {
        guard let item,
              item.state == .completed,
              let outputPath = item.outputFilePath,
              item.convertedBackExtension == nil,
              item.sourceFilePath != outputPath else {
            return false
        }
        return FileManager.default.fileExists(atPath: item.sourceFilePath)
    }

    private var isShowingOriginalNow: Bool {
        canCompareWithOriginal && showingOriginalComparison && originalComparisonMedia != nil
    }

    private var shownPath: String? {
        guard let item else { return nil }
        if item.state == .completed, let output = item.outputFilePath { return output }
        return item.sourceFilePath
    }

    private var comparisonCacheKey: String {
        guard let item, canCompareWithOriginal else { return "" }
        return "\(item.sourceFilePath)#\(item.options.crop?.cacheKey ?? "full")"
    }

    private var loadedMedia: JXLViewedMedia? {
        guard let path = shownPath,
              case .loaded(let loadedPath, let media) = decodeResult,
              loadedPath == path else { return nil }
        return media
    }

    private var activeDisplayedMedia: JXLViewedMedia? {
        isShowingOriginalNow ? originalComparisonMedia : loadedMedia
    }

    private var decodedImage: UIImage? {
        if isShowingOriginalNow, let orig = originalComparisonMedia {
            return orig.primaryImage
        }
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
        if !showingOutput && !decodeFailed { return placeholder }
        return nil
    }

    private var referenceImageSize: CGSize {
        if let resultSize = loadedMedia?.primaryImage.size, resultSize.width > 0, resultSize.height > 0 {
            return resultSize
        }
        return displayedImage?.size ?? .zero
    }

    var body: some View {
        GeometryReader { geometry in
            let shown = displayedImage
            let baseFrame = fittedFrame(for: referenceImageSize, in: geometry.size)
            let frame = zoomedFrame(baseFrame: baseFrame, in: geometry.size)
            ZStack {
                (chromeHidden ? Color.black : Color(.systemBackground))
                    .ignoresSafeArea()
                if let shown {
                    JXLMediaDisplaySurface(
                        media: activeDisplayedMedia,
                        fallbackImage: shown,
                        fittedFrame: frame,
                        chromeHidden: chromeHidden,
                        activeImageBinding: isShowingOriginalNow ? nil : $activePlaybackImage,
                        accessibilityVariantValue: showingOutput ? (isShowingOriginalNow ? originalPicture : "JPEG XL") : nil
                    )
                    if loupeOn, let decodedImage {
                        JXLLoupe(image: decodedImage, imageFrame: frame,
                                 point: clampedPoint(loupePoint ?? CGPoint(x: frame.midX, y: frame.midY), in: frame),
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
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("jxl-photo-decoding")
                }
                if !chromeHidden, let item, item.state == .failed {
                    VStack {
                        Spacer()
                        HStack(spacing: 10) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.red)
                                .accessibilityHidden(true)
                            Text(item.errorMessage ?? String(localized: "Couldn\u{2019}t convert this photo."))
                                .font(.footnote)
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 4)
                            if item.convertedBackExtension == nil, let onReconvert {
                                Button("Convert Again") {
                                    onReconvert(item)
                                }
                                .buttonStyle(.glassProminent)
                                .controlSize(.small)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                                .accessibilityIdentifier("jxl-photo-retry")
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color(.secondarySystemBackground).opacity(0.95), in: .rect(cornerRadius: 16))
                        .padding(.horizontal, 16)
                        .padding(.bottom, 16)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("jxl-photo-failed-banner")
                    }
                }
                #if DEBUG
                Text(verbatim: "zoom \(zoomScale) \(pinchDebugLog)")
                    .font(.system(size: 1))
                    .foregroundStyle(.clear)
                    .frame(width: 1, height: 1)
                    .allowsHitTesting(false)
                    .accessibilityIdentifier("jxl-photo-zoom-debug")
                #endif
            }
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                guard !loupeOn, displayedImage != nil else { return }
                toggleDoubleTapZoom()
            }
            .onTapGesture {
                #if DEBUG
                pinchDebugLog += " tap"
                #endif
                guard !loupeOn, displayedImage != nil else { return }
                toggleChromeVisibility()
            }
            .gesture(
                JXLPinchRecognizer(
                    onChange: { magnification in
                        #if DEBUG
                        pinchDebugLog += String(format: " c%.2f", magnification)
                        #endif
                        guard displayedImage != nil else { return }
                        let nextScale = min(6.0, max(1.0, committedZoomScale * magnification))
                        zoomScale = nextScale
                        panOffset = clampedPanOffset(committedPanOffset, baseFrame: baseFrame, scale: nextScale, in: geometry.size)
                    },
                    onEnd: {
                        #if DEBUG
                        pinchDebugLog += " end"
                        #endif
                        committedZoomScale = zoomScale
                        if zoomScale <= 1.01 {
                            zoomScale = 1.0
                            committedZoomScale = 1.0
                            panOffset = .zero
                            committedPanOffset = .zero
                        } else {
                            panOffset = clampedPanOffset(panOffset, baseFrame: baseFrame, scale: zoomScale, in: geometry.size)
                            committedPanOffset = panOffset
                        }
                    }
                )
            )
            .finishingGesture(
                DragGesture(minimumDistance: loupeOn ? 0 : 8)
                    .onChanged { value in
                        if loupeOn {
                            loupePoint = clampedPoint(value.location, in: frame)
                        } else if zoomScale > 1.01 {
                            let candidate = CGSize(
                                width: committedPanOffset.width + value.translation.width,
                                height: committedPanOffset.height + value.translation.height
                            )
                            panOffset = clampedPanOffset(candidate, baseFrame: baseFrame, scale: zoomScale, in: geometry.size)
                        }
                    },
                including: (loupeOn || zoomScale > 1.01) ? .all : .subviews
            ) {
                if !loupeOn && zoomScale > 1.01 {
                    committedPanOffset = panOffset
                }
            }
            .accessibilityAction(named: chromeHidden ? "Show controls" : "Hide controls") {
                guard !loupeOn, displayedImage != nil else { return }
                toggleChromeVisibility()
            }
            .accessibilityAction(named: zoomScale > 1.05 ? "Reset zoom" : "Zoom in") {
                guard !loupeOn, displayedImage != nil else { return }
                toggleDoubleTapZoom()
            }
            .modifier(JXLLoupeAccessibilityActionsModifier(loupeOn: loupeOn, frame: frame, nudge: nudgeLoupe))
        }
        .ignoresSafeArea(edges: chromeHidden ? .all : [])
        .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
        .navigationTitle(item?.displayStem ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(hidesTabBar || chromeHidden ? .hidden : .automatic, for: .tabBar)
        .toolbarVisibility(chromeHidden ? .hidden : .visible, for: .navigationBar, .bottomBar)
        .statusBarHidden(chromeHidden)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if canCompareWithOriginal {
                    Button {
                        showingOriginalComparison.toggle()
                    } label: {
                        Label(
                            originalPicture,
                            systemImage: isShowingOriginalNow ? "square.fill.on.square" : "square.on.square"
                        )
                        .labelStyle(.iconOnly)
                    }
                    .disabled(originalComparisonMedia == nil || loadedMedia == nil)
                    .accessibilityLabel(isShowingOriginalNow ? "Original, On" : "Original, Off")
                    .accessibilityHint("Switches between the JPEG XL result and the original photo at the same position and zoom.")
                    .accessibilityAddTraits(isShowingOriginalNow ? [.isSelected] : [])
                    .accessibilityIdentifier("jxl-photo-compare")
                    .sensoryFeedback(.selection, trigger: showingOriginalComparison)
                }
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
                            if item.convertedBackExtension == nil && !item.isAnimatedItem && item.outputExtension.lowercased() == "jxl" {
                                Button("Save PNG", systemImage: "photo") {
                                    convertVM.exportLosslessPNG(for: item)
                                }
                            }
                        }
                        Button("Rename", systemImage: "pencil") {
                            renameDraft = item.displayStem
                            showingRenameAlert = true
                        }
                        if item.convertedBackExtension == nil, !item.isOpened, let onReconvert {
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
                .accessibilityValue(savedToPhotos ? String(localized: "Saved") : (saving ? String(localized: "Saving") : ""))
                .accessibilityHint("Saves this converted image to your Photos library.")
                .sensoryFeedback(.success, trigger: saved)
            }
        }
        .sheet(isPresented: $showingInfo, onDismiss: runPendingInfoDismissAction) {
            if let item {
                JXLInfoSheet(
                    convertVM: convertVM,
                    item: item,
                    pixelSize: loadedMedia.map { CGSize(width: $0.pixelWidth, height: $0.pixelHeight) } ?? (decodedImage?.size ?? .zero),
                    media: loadedMedia,
                    onRequestDismissAction: { action in
                        pendingInfoDismissAction = action
                    }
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
        .onAppear {
            savedToPhotos = (item?.savedToPhotosAssetIdentifier?.isEmpty == false)
        }
        .onChange(of: item?.savedToPhotosAssetIdentifier) { _, updated in
            savedToPhotos = (updated?.isEmpty == false)
        }
        .task(id: shownPath) {
            guard let path = shownPath else { return }
            let isOutput = showingOutput
            loupeOn = false
            showingOriginalComparison = false
            zoomScale = 1.0
            committedZoomScale = 1.0
            panOffset = .zero
            committedPanOffset = .zero
            if isOutput {
                placeholder = nil
            } else if placeholder == nil, let source = item?.sourceFilePath {
                placeholder = await JXLThumbnails.shared.load(path: source, maxPixel: 480)
            }
            activePlaybackImage = nil
            let loaded = await JXLMediaViewerLoader.load(atPath: path)
            guard !Task.isCancelled else { return }
            if let loaded {
                decodeResult = .loaded(path: path, media: loaded)
            } else {
                chromeHidden = false
                decodeResult = .failed(path: path)
            }
        }
        .task(id: comparisonCacheKey) {
            guard canCompareWithOriginal, let item else {
                originalComparisonMedia = nil
                showingOriginalComparison = false
                return
            }
            let sourcePath = item.sourceFilePath
            let cropSpec = item.options.crop
            let loadedOriginal = await Self.loadAlignedOriginalMedia(atPath: sourcePath, crop: cropSpec)
            guard !Task.isCancelled else { return }
            originalComparisonMedia = loadedOriginal
            if loadedOriginal == nil {
                showingOriginalComparison = false
            }
        }
    }

    private static func loadAlignedOriginalMedia(atPath path: String, crop: JXLCropSpec?) async -> JXLViewedMedia? {
        if let crop {
            return await Task.detached(priority: .userInitiated) {
                guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else {
                    return nil
                }
                let opts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 8192,
                    kCGImageSourceShouldCacheImmediately: true,
                ]
                guard let orientedCG = CGImageSourceCreateThumbnailAtIndex(
                    src,
                    CGImageSourceGetPrimaryImageIndex(src),
                    opts as CFDictionary
                ) else {
                    return nil
                }
                guard let croppedUI = JXLThumbnails.renderCroppedPreview(
                    cgImage: orientedCG,
                    crop: crop,
                    maxPixel: 8192
                ) else {
                    return nil
                }
                return JXLViewedMedia(primaryImage: croppedUI, isHDR: false)
            }.value
        }
        return await JXLMediaViewerLoader.load(atPath: path)
    }

    private func toggleChromeVisibility() {
        if reduceMotion {
            chromeHidden.toggle()
        } else {
            withAnimation(.easeInOut(duration: 0.2)) { chromeHidden.toggle() }
        }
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

    private func runPendingInfoDismissAction() {
        guard let action = pendingInfoDismissAction else { return }
        pendingInfoDismissAction = nil
        switch action {
        case .saveToFiles(let targetID):
            if let updated = convertVM.queue.items.first(where: { $0.id == targetID }) {
                convertVM.prepareFilesExport(for: updated)
            }
        case .restoreOriginalJPEG(let targetID):
            if let updated = convertVM.queue.items.first(where: { $0.id == targetID }) {
                convertVM.restoreOriginalJPEG(for: updated)
            }
        case .exportLosslessPNG(let targetID):
            if let updated = convertVM.queue.items.first(where: { $0.id == targetID }) {
                convertVM.exportLosslessPNG(for: updated)
            }
        }
    }

    private func clampedPoint(_ point: CGPoint, in frame: CGRect) -> CGPoint {
        CGPoint(
            x: min(max(point.x, frame.minX), frame.maxX),
            y: min(max(point.y, frame.minY), frame.maxY)
        )
    }

    private func nudgeLoupe(dx: CGFloat, dy: CGFloat, in frame: CGRect) {
        guard loupeOn, frame.width > 0, frame.height > 0 else { return }
        let base = loupePoint ?? CGPoint(x: frame.midX, y: frame.midY)
        loupePoint = clampedPoint(CGPoint(x: base.x + dx, y: base.y + dy), in: frame)
    }

    private var outputURL: URL? {
        guard let item, item.state == .completed, let path = item.outputFilePath else { return nil }
        return URL(fileURLWithPath: path)
    }

    private var loupeCaption: String {
        if isShowingOriginalNow { return originalPicture }
        guard let item, item.state == .completed else { return originalPicture }
        if item.isOpened { return "JPEG XL" }
        if item.convertedBackExtension == "jpg" { return String(localized: "Restored JPEG") }
        if item.convertedBackExtension == "png" { return "PNG" }
        return (item.keptKind == .jpegBytes || item.keptKind == .pixels || item.options.fidelity == .exact)
            ? String(localized: "JPEG XL, every pixel")
            : "JPEG XL"
    }

    @ViewBuilder private var sizeLine: some View {
        if let item, item.isOpened {
            Text(JXLWords.bytes(item.sourceBytes))
                .font(.footnote.weight(.semibold).monospacedDigit())
                .fixedSize()
                .accessibilityIdentifier("jxl-size")
        } else if let item, let output = item.outputBytes, item.state == .completed {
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
            Text(item.state == .running ? String(localized: "Converting")
                 : item.state == .failed ? String(localized: "Couldn\u{2019}t convert")
                 : JXLWords.bytes(item.sourceBytes))
                .font(.footnote.weight(.semibold))
                .fixedSize()
        }
    }

    private func fittedFrame(for imageSize: CGSize, in container: CGSize) -> CGRect {
        JXLZoomViewportMath.fittedFrame(for: imageSize, in: container)
    }

    private func clampedPanOffset(_ offset: CGSize, baseFrame: CGRect, scale: CGFloat, in container: CGSize) -> CGSize {
        JXLZoomViewportMath.clampedPanOffset(offset, baseFrame: baseFrame, scale: scale, in: container)
    }

    private func zoomedFrame(baseFrame: CGRect, in container: CGSize) -> CGRect {
        JXLZoomViewportMath.zoomedFrame(baseFrame: baseFrame, scale: zoomScale, panOffset: panOffset, in: container)
    }
}

public enum JXLZoomViewportMath {
    public static func fittedFrame(for imageSize: CGSize, in container: CGSize) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0, container.width > 0, container.height > 0 else {
            return CGRect(origin: .zero, size: container)
        }
        let scale = min(container.width / imageSize.width, container.height / imageSize.height)
        let size = CGSize(width: imageSize.width * scale, height: imageSize.height * scale)
        return CGRect(
            x: (container.width - size.width) / 2,
            y: (container.height - size.height) / 2,
            width: size.width,
            height: size.height
        )
    }

    public static func clampedPanOffset(
        _ offset: CGSize,
        baseFrame: CGRect,
        scale: CGFloat,
        in container: CGSize
    ) -> CGSize {
        guard scale > 1.01 else { return .zero }
        let maxDX = max(0, (baseFrame.width * scale - container.width) / 2)
        let maxDY = max(0, (baseFrame.height * scale - container.height) / 2)
        return CGSize(
            width: min(max(offset.width, -maxDX), maxDX),
            height: min(max(offset.height, -maxDY), maxDY)
        )
    }

    public static func zoomedFrame(
        baseFrame: CGRect,
        scale: CGFloat,
        panOffset: CGSize,
        in container: CGSize
    ) -> CGRect {
        let clamped = clampedPanOffset(panOffset, baseFrame: baseFrame, scale: scale, in: container)
        let w = baseFrame.width * scale
        let h = baseFrame.height * scale
        return CGRect(
            x: baseFrame.midX - w / 2 + clamped.width,
            y: baseFrame.midY - h / 2 + clamped.height,
            width: w,
            height: h
        )
    }
}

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
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Pixel loupe")
        .accessibilityValue(caption)
        .accessibilityIdentifier("jxl-loupe-view")
    }
}

private struct JXLLoupeAccessibilityActionsModifier: ViewModifier {
    let loupeOn: Bool
    let frame: CGRect
    let nudge: (CGFloat, CGFloat, CGRect) -> Void

    @ViewBuilder
    func body(content: Content) -> some View {
        if loupeOn {
            content
                .accessibilityAction(named: "Move loupe left") {
                    nudge(-frame.width * 0.12, 0, frame)
                }
                .accessibilityAction(named: "Move loupe right") {
                    nudge(frame.width * 0.12, 0, frame)
                }
                .accessibilityAction(named: "Move loupe up") {
                    nudge(0, -frame.height * 0.12, frame)
                }
                .accessibilityAction(named: "Move loupe down") {
                    nudge(0, frame.height * 0.12, frame)
                }
        } else {
            content
        }
    }
}

struct JXLInfoSheet: View {
    var convertVM: JXLConvertViewModel
    let item: JXLQueueItem
    let pixelSize: CGSize
    var media: JXLViewedMedia? = nil
    fileprivate var onRequestDismissAction: ((JXLPhotoScreen.InfoDismissAction) -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var editedStem: String

    fileprivate init(
        convertVM: JXLConvertViewModel,
        item: JXLQueueItem,
        pixelSize: CGSize,
        media: JXLViewedMedia? = nil,
        onRequestDismissAction: ((JXLPhotoScreen.InfoDismissAction) -> Void)? = nil
    ) {
        self.convertVM = convertVM
        self.item = item
        self.pixelSize = pixelSize
        self.media = media
        self.onRequestDismissAction = onRequestDismissAction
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
                    LabeledContent(originalPicture, value: "\(JXLWords.kind(item.filename)), \(JXLWords.bytes(item.sourceBytes))")
                    if let output = item.outputBytes, !item.isOpened {
                        let outputLabel = item.convertedBackExtension == "jpg"
                            ? String(localized: "Restored JPEG")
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
                            let targetID = item.id
                            convertVM.queue.rename(id: targetID, to: editedStem)
                            onRequestDismissAction?(.saveToFiles(targetID))
                            dismiss()
                        }
                        .accessibilityHint("Exports this converted file to the Files app.")
                        if item.canRestoreJPEG {
                            Button("Restore Original JPEG", systemImage: "arrow.uturn.backward") {
                                let targetID = item.id
                                convertVM.queue.rename(id: targetID, to: editedStem)
                                onRequestDismissAction?(.restoreOriginalJPEG(targetID))
                                dismiss()
                            }
                            .accessibilityHint("Reconstructs the original JPEG file from this lossless JPEG XL.")
                            .accessibilityIdentifier("jxl-info-restore-jpeg")
                        }
                        if item.convertedBackExtension == nil && !item.isAnimatedItem && item.outputExtension.lowercased() == "jxl" {
                            Button("Save PNG", systemImage: "photo") {
                                let targetID = item.id
                                convertVM.queue.rename(id: targetID, to: editedStem)
                                onRequestDismissAction?(.exportLosslessPNG(targetID))
                                dismiss()
                            }
                            .accessibilityIdentifier("jxl-info-save-png")
                        }
                    }
                }

                if let error = item.errorMessage {
                    Section("Problem") {
                        Text(error).foregroundStyle(.secondary)
                    }
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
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
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationSizing(.form)
        .presentationBackground(Color(.systemGroupedBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-info-sheet")
    }

    private var keptWords: String {
        if item.keptKind == .jpegBytes {
            return String(localized: "Restores your JPEG")
        }
        if item.keptKind == .pixels || item.options.fidelity == .exact {
            return String(localized: "Every pixel")
        }
        return String(localized: "The look")
    }
}

struct JXLPinchRecognizer: UIGestureRecognizerRepresentable {
    let onChange: (CGFloat) -> Void
    let onEnd: () -> Void

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UIPinchGestureRecognizer {
        let recognizer = UIPinchGestureRecognizer()
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPinchGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began, .changed:
            onChange(recognizer.scale)
        case .ended, .cancelled, .failed:
            onEnd()
        default:
            break
        }
    }
}
