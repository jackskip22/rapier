// SPDX-License-Identifier: MIT
import SwiftUI
import UIKit

enum JXLResultNotes {
    static func rowLine(for item: JXLQueueItem) -> String {
        switch item.state {
        case .pending:
            return String(localized: "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} waiting")
        case .running:
            let pct = Int((item.progress * 100).rounded())
            if pct > 1 && pct < 100 {
                return "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} \(pct)%"
            }
            return String(localized: "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} converting")
        case .failed:
            return item.errorMessage ?? String(localized: "Couldn\u{2019}t convert")
        case .canceled:
            return String(localized: "Canceled")
        case .completed:
            guard let output = item.outputBytes else {
                return JXLWords.bytes(item.sourceBytes)
            }
            if item.isOpened { return JXLWords.bytes(output) }
            if let backExt = item.convertedBackExtension {
                let formatLabel = backExt == "jpg" ? String(localized: "Restored JPEG") : "PNG"
                return "\(JXLWords.bytes(item.sourceBytes)) \u{2192} \(JXLWords.bytes(output)) \u{00B7} \(formatLabel)"
            }
            if let frames = item.mediaFrameCount, frames > 0, let seconds = item.mediaDurationSeconds {
                var mediaParts = [
                    "\(JXLWords.bytes(item.sourceBytes)) \u{2192} \(JXLWords.bytes(output))",
                ]
                if !item.isVideoSource {
                    mediaParts.append(JXLWords.change(from: item.sourceBytes, to: output))
                }
                mediaParts.append(String(localized: "\(frames) frames"))
                mediaParts.append(String(localized: "\(String(format: "%.1f", seconds)) s"))
                if item.mediaScaled, let w = item.outputWidth, let h = item.outputHeight {
                    mediaParts.append(String(localized: "made \(w)\u{00D7}\(h)"))
                }
                if item.mediaCut {
                    if item.isVideoSource {
                        mediaParts.append(String(localized: "cut to fit this device"))
                    } else if let total = item.mediaTotalFrameCount, total > frames {
                        mediaParts.append(String(localized: "first \(frames) of \(total) frames, to fit this device"))
                    }
                }
                if item.mediaAudioDropped {
                    mediaParts.append(String(localized: "sound dropped"))
                }
                if item.locationRemoved {
                    mediaParts.append(String(localized: "location removed"))
                }
                return mediaParts.joined(separator: " \u{00B7} ")
            }
            var parts = [
                "\(JXLWords.bytes(item.sourceBytes)) \u{2192} \(JXLWords.bytes(output))",
                JXLWords.change(from: item.sourceBytes, to: output),
            ]
            if let side = item.options.longerSide,
               let w = item.outputWidth,
               let h = item.outputHeight,
               max(w, h) == side {
                parts.append("\(side) px")
            }
            if item.locationRemoved {
                parts.append(String(localized: "location removed"))
            }
            if item.keptKind == .jpegBytes {
                parts.append(String(localized: "restores your JPEG"))
                if item.exactKept {
                    parts.append(String(localized: "lossy is no smaller"))
                }
            } else if item.losslessFallback || item.keptKind == .pixels || item.options.fidelity == .exact {
                parts.append(String(localized: "lossless"))
            }
            return parts.joined(separator: " \u{00B7} ")
        }
    }
}

struct JXLResultsListView: View {
    var convertVM: JXLConvertViewModel
    let wide: Bool
    let selectedID: String?
    let onSelectWide: (String) -> Void
    let onReconvertItem: (JXLQueueItem) -> Void
    let onEditDetails: (JXLQueueItem) -> Void
    let onCropItem: (JXLQueueItem) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.displayScale) private var displayScale
    @State private var listPrefetcher = JXLThumbnailWindowPrefetcher(surfaceID: "library-results-list")

    private var rowMetrics: JXLThumbnailCellMetrics {
        JXLThumbnailCellMetrics.fixedPointSize(width: 52, height: 52, displayScale: displayScale)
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
        let metrics = rowMetrics
        LazyVStack(spacing: 10) {
            ForEach(Array(convertVM.queue.items.enumerated()), id: \.element.id) { index, item in
                VStack(alignment: .leading, spacing: 8) {
                JXLThumbnailTopBar(
                    item: item,
                    onCrop: { onCropItem(item) },
                    onEditDetails: { onEditDetails(item) },
                    onRemove: {
                        if reduceMotion {
                            convertVM.queue.remove(id: item.id)
                        } else {
                            withAnimation(.smooth) { convertVM.queue.remove(id: item.id) }
                        }
                    }
                )
                HStack(spacing: 12) {
                    if wide {
                        Button {
                            onSelectWide(item.id)
                        } label: {
                            JXLResultRowLabel(
                                item: item,
                                selected: item.id == selectedID,
                                targetPixelSize: metrics.targetPixelSize,
                                rowIndex: index
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(JXLLibraryScreen.itemAccessibilityHint(for: item, defaultHint: String(localized: "Shows this photo in the detail pane.")))
                        .accessibilityIdentifier("jxl-photo")
                    } else {
                        NavigationLink(value: item.id) {
                            JXLResultRowLabel(
                                item: item,
                                selected: false,
                                targetPixelSize: metrics.targetPixelSize,
                                rowIndex: index
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(JXLLibraryScreen.itemAccessibilityHint(for: item, defaultHint: String(localized: "Opens this photo.")))
                        .accessibilityIdentifier("jxl-photo")
                    }

                    Menu {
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
                            onEditDetails(item)
                        }
                        if item.isStillConverterItem {
                            Button("Crop", systemImage: "crop") {
                                onCropItem(item)
                            }
                        }
                        if item.convertedBackExtension == nil && !item.isOpened {
                            Button("Convert Again", systemImage: "slider.horizontal.3") {
                                onReconvertItem(item)
                            }
                        }
                        Section {
                            Button("Remove", systemImage: "trash", role: .destructive) {
                                if reduceMotion {
                                    convertVM.queue.remove(id: item.id)
                                } else {
                                    withAnimation(.smooth) {
                                        convertVM.queue.remove(id: item.id)
                                    }
                                }
                            }
                        }
                    } label: {
                        Label("Actions for \(item.displayStem)", systemImage: "ellipsis.circle")
                            .labelStyle(.iconOnly)
                            .font(.title3)
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Shows save, rename, reconvert, and remove options.")
                    .accessibilityIdentifier("jxl-row-actions")
                }
                }
                .padding(12)
                .background(
                    item.id == selectedID && wide
                        ? Color.accentColor.opacity(0.12)
                        : Color(.secondarySystemBackground),
                    in: .rect(cornerRadius: 18)
                )
                .overlay {
                    if item.id == selectedID && wide {
                        RoundedRectangle(cornerRadius: 18)
                            .strokeBorder(Color.accentColor, lineWidth: colorSchemeContrast == .increased ? 2.5 : 1.5)
                    } else if colorSchemeContrast == .increased {
                        RoundedRectangle(cornerRadius: 18)
                            .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                    }
                }
                .onAppear {
                    listPrefetcher.cellDidAppear(
                        index: index,
                        itemCount: convertVM.queue.items.count,
                        metrics: metrics,
                        aheadRows: 10,
                        behindRows: 5,
                        itemAt: thumbnailDescriptor(at:)
                    )
                }
                .onDisappear {
                    listPrefetcher.cellDidDisappear(
                        index: index,
                        itemCount: convertVM.queue.items.count,
                        metrics: metrics,
                        aheadRows: 10,
                        behindRows: 5,
                        itemAt: thumbnailDescriptor(at:)
                    )
                }
            }
        }
        .frame(maxWidth: wide ? .infinity : 640)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
        .onChange(of: metrics) { _, updated in
            listPrefetcher.updateMetrics(
                updated,
                itemCount: convertVM.queue.items.count,
                aheadRows: 10,
                behindRows: 5,
                itemAt: thumbnailDescriptor(at:)
            )
        }
        .onDisappear {
            listPrefetcher.stop()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-results-list")
    }
}

private struct JXLResultRowLabel: View {
    let item: JXLQueueItem
    let selected: Bool
    var targetPixelSize: CGSize = CGSize(width: 160, height: 160)
    var rowIndex: Int = 0
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @State private var thumb: UIImage?

    private var maxPixelSide: CGFloat {
        max(targetPixelSize.width, targetPixelSize.height)
    }

    private var shownThumb: UIImage? {
        if let thumb { return thumb }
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
        let displayed = shownThumb
        HStack(spacing: 12) {
            JXLThumbnails.placeholderFillColor()
                .frame(width: 52, height: 52)
                .overlay {
                    if let displayed {
                        Image(uiImage: displayed)
                            .resizable()
                            .scaledToFill()
                    } else {
                        Image(systemName: item.state == .failed ? "exclamationmark.triangle" : "photo")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                }
                .clipShape(.rect(cornerRadius: 10))
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: 10)
                            .strokeBorder(Color.accentColor, lineWidth: colorSchemeContrast == .increased ? 2.5 : 2)
                    } else {
                        RoundedRectangle(cornerRadius: 10)
                            .strokeBorder(
                                JXLThumbnails.borderColor(increasedContrast: colorSchemeContrast == .increased),
                                lineWidth: 1
                            )
                    }
                }
                .task(id: "\(item.sourceFilePath)#\(item.outputFilePath ?? "")#\(item.preferredPhotoAssetIdentifier ?? "")#\(Int(targetPixelSize.width))x\(Int(targetPixelSize.height))#\(item.options.crop?.cacheKey ?? "full")") {
                    if let immediate = shownThumb {
                        if thumb !== immediate {
                            thumb = immediate
                        }
                        #if DEBUG
                        JXLThumbnailScrollTelemetry.shared.cellDidRenderImage(surface: "library-results-list", itemID: item.id)
                        #endif
                        return
                    }
                    var loaded: UIImage?
                    if let assetID = item.preferredPhotoAssetIdentifier {
                        loaded = await JXLPhotoThumbnailCache.shared.loadThumbnail(
                            assetIdentifier: assetID,
                            targetSize: targetPixelSize
                        ) { degraded in
                            if thumb == nil {
                                thumb = degraded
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
                    thumb = loaded
                    #if DEBUG
                    JXLThumbnailScrollTelemetry.shared.cellDidRenderImage(surface: "library-results-list", itemID: item.id)
                    #endif
                }
                #if DEBUG
                .onAppear {
                    JXLThumbnailScrollTelemetry.shared.cellDidAppear(
                        surface: "library-results-list",
                        itemID: item.id,
                        index: rowIndex,
                        hasImageNow: shownThumb != nil
                    )
                }
                .onDisappear {
                    JXLThumbnailScrollTelemetry.shared.cellDidDisappear(surface: "library-results-list", itemID: item.id)
                }
                #endif

            VStack(alignment: .leading, spacing: 3) {
                Text(item.effectiveOutputFilename)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                Text(JXLResultNotes.rowLine(for: item))
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(item.state == .failed ? Color.red : Color.secondary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 4 : 2)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(item.displayStem)
        .accessibilityValue(JXLResultNotes.rowLine(for: item))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
