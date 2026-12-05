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

    var body: some View {
        LazyVStack(spacing: 10) {
            ForEach(convertVM.queue.items) { item in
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
                            JXLResultRowLabel(item: item, selected: item.id == selectedID)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Shows this photo in the detail pane.")
                        .accessibilityIdentifier("jxl-photo")
                    } else {
                        NavigationLink(value: item.id) {
                            JXLResultRowLabel(item: item, selected: false)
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
                            .padding(6)
                    }
                    .buttonStyle(.plain)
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
                            .strokeBorder(Color.accentColor, lineWidth: 1.5)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-results-list")
    }
}

private struct JXLResultRowLabel: View {
    let item: JXLQueueItem
    let selected: Bool
    @State private var thumb: UIImage?

    var body: some View {
        HStack(spacing: 12) {
            Color(.tertiarySystemFill)
                .frame(width: 52, height: 52)
                .overlay {
                    if let thumb {
                        Image(uiImage: thumb)
                            .resizable()
                            .scaledToFill()
                    }
                }
                .clipShape(.rect(cornerRadius: 10))
                .task(id: "\(item.sourceFilePath)#\(item.options.crop?.cacheKey ?? "full")") {
                    thumb = await JXLThumbnails.shared.load(path: item.sourceFilePath, maxPixel: 160, crop: item.options.crop)
                }

            VStack(alignment: .leading, spacing: 3) {
                Text(item.effectiveOutputFilename)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(JXLResultNotes.rowLine(for: item))
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(item.state == .failed ? Color.red : Color.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
