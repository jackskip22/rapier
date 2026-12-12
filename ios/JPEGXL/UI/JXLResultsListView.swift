// SPDX-License-Identifier: MIT
// Results list view and row summaries for JPEG XL conversions: shows each file's editable name,
// before-and-after sizes, percentage change, conversion notes, and per-item actions.
import SwiftUI
import UIKit

enum JXLResultNotes {
    static func rowLine(for item: JXLQueueItem) -> String {
        switch item.state {
        case .pending:
            return "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} waiting"
        case .running:
            let pct = Int((item.progress * 100).rounded())
            if pct > 1 && pct < 100 {
                return "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} \(pct)%"
            }
            return "\(JXLWords.bytes(item.sourceBytes)) \u{00B7} converting"
        case .failed:
            return item.errorMessage ?? "Couldn\u{2019}t convert"
        case .canceled:
            return "Canceled"
        case .completed:
            guard let output = item.outputBytes else {
                return JXLWords.bytes(item.sourceBytes)
            }
            if let backExt = item.convertedBackExtension {
                let formatLabel = backExt == "jpg" ? "Restored JPEG" : "PNG"
                return "\(JXLWords.bytes(item.sourceBytes)) \u{2192} \(JXLWords.bytes(output)) \u{00B7} \(formatLabel)"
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
                parts.append("location removed")
            }
            if item.keptKind == .jpegBytes {
                parts.append("restores your JPEG")
                if item.exactKept {
                    parts.append("lossy is no smaller")
                }
            } else if item.losslessFallback || item.keptKind == .pixels || item.options.fidelity == .exact {
                parts.append("lossless")
            }
            return parts.joined(separator: " \u{00B7} ")
        }
    }
}

struct JXLResultsListView: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel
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
                        .accessibilityHint("Shows this photo in the detail pane.")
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
                        .accessibilityHint("Opens this photo.")
                        .accessibilityIdentifier("jxl-photo")
                    }

                    Menu {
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
                            onEditDetails(item)
                        }
                        if item.isStillConverterItem {
                            Button("Crop", systemImage: "crop") {
                                onCropItem(item)
                            }
                        }
                        if item.convertedBackExtension == nil {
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
        .padding(.horizontal, 16)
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
            Color(.tertiarySystemFill)
                .frame(width: 52, height: 52)
                .overlay {
                    if let displayed {
                        Image(uiImage: displayed)
                            .resizable()
                            .scaledToFill()
                    }
                }
                .clipShape(.rect(cornerRadius: 10))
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
