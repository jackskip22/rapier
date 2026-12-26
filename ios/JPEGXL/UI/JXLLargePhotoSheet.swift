// SPDX-License-Identifier: MIT
import SwiftUI
import UIKit

public struct JXLLargePhotoPrompt: Identifiable, Sendable {
    public enum BatchKind: Sendable {
        case importedFiles([JXLImportedFile], ephemeralDirectories: [URL])
        case streamingPickerFiles([JXLImportedFile], streamID: UUID, ephemeralDirectories: [URL])
        case reconvertIDs([String])
    }

    public let id: UUID
    public let candidates: [JXLLargePhotoCandidate]
    public let copy: JXLLargePhotoSheetCopy
    let batch: BatchKind
    let baseOptions: JXLEncodeOptions

    public init?(
        id: UUID = UUID(),
        candidates: [JXLLargePhotoCandidate],
        batch: BatchKind,
        baseOptions: JXLEncodeOptions
    ) {
        guard let copy = JXLLargePhotoRule.sheetCopy(for: candidates) else {
            return nil
        }
        self.id = id
        self.candidates = candidates
        self.copy = copy
        self.batch = batch
        self.baseOptions = baseOptions
    }
}

struct JXLLargePhotoSheet: View {
    let prompt: JXLLargePhotoPrompt
    let wide: Bool
    var convertVM: JXLConvertViewModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .center, spacing: 12) {
                    Text(prompt.copy.title)
                        .font(.title2.weight(.bold))
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    Button {
                        convertVM.cancelPendingLargePhotoPrompt()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.body.weight(.semibold))
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .hoverEffect(.highlight)
                    .accessibilityLabel(prompt.copy.closeLabel)
                    .accessibilityHint("Cancels converting these large images.")
                    .accessibilityIdentifier("jxl-large-photo-close")
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text(prompt.copy.sizeLine)
                        .font(.body)
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                        .accessibilityIdentifier("jxl-large-photo-size")
                    Text(prompt.copy.recommendedLine)
                        .font(.body)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("jxl-large-photo-recommended")
                }

                VStack(alignment: .leading, spacing: 12) {
                    Toggle(
                        prompt.copy.toggleLabel,
                        isOn: Binding(
                            get: { convertVM.downsizeLargeImages },
                            set: { newValue in
                                if reduceMotion {
                                    convertVM.setDownsizeLargeImages(newValue)
                                } else {
                                    withAnimation(.snappy(duration: 0.22)) {
                                        convertVM.setDownsizeLargeImages(newValue)
                                    }
                                }
                            }
                        )
                    )
                    .accessibilityHint("Scales images above 5 megapixels to 2,048 pixels on the longer side before encoding.")
                    .accessibilityIdentifier("jxl-large-photo-toggle")
                }
                .padding(16)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
                .overlay {
                    if colorSchemeContrast == .increased {
                        RoundedRectangle(cornerRadius: 20)
                            .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                    }
                }
            }
            .frame(maxWidth: 560, alignment: .leading)
            .padding(.horizontal, JXLActionBarMetrics.horizontalInset)
            .padding(.top, 24)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color(.systemBackground))
        .jxlBottomActionBar(maxWidth: 560) {
            Button {
                convertVM.confirmPendingLargePhotoPrompt(downsize: convertVM.downsizeLargeImages)
            } label: {
                Text(prompt.copy.continueLabel)
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .frame(maxWidth: 560)
            .accessibilityHint("Continues converting with your selected large-image size option.")
            .accessibilityIdentifier("jxl-large-photo-continue")
        }
        .presentationDetents(
            wide || dynamicTypeSize.isAccessibilitySize ? [.large] : [.fraction(0.65), .large]
        )
        .presentationSizing(.form)
        .presentationBackground(Color(.systemBackground))
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-large-photo-sheet")
    }
}
