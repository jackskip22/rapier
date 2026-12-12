// SPDX-License-Identifier: MIT
// Per-item "Image details" sheet opened from the middle pencil button on any converter thumbnail:
// edits the saved file name, and for still images edits per-item "Longer side" (Original, 2048, 1920, 1280, 640)
// and "Remove location", re-encoding that item when its encode options change.
import SwiftUI

public enum JXLItemLongerSideChoice: Int, CaseIterable, Identifiable, Sendable {
    case original = 0
    case px2048 = 2048
    case px1920 = 1920
    case px1280 = 1280
    case px640 = 640

    public var id: Int { rawValue }

    public var label: String {
        switch self {
        case .original: return "Original"
        case .px2048: return "2048"
        case .px1920: return "1920"
        case .px1280: return "1280"
        case .px640: return "640"
        }
    }

    public var pixelLimit: Int? {
        rawValue > 0 ? rawValue : nil
    }

    public init(pixelLimit: Int?) {
        switch pixelLimit ?? 0 {
        case 2048: self = .px2048
        case 1920: self = .px1920
        case 1280: self = .px1280
        case 640: self = .px640
        default: self = .original
        }
    }
}

struct JXLItemDetailsSheet: View {
    let item: JXLQueueItem
    let onSave: (_ fileName: String, _ longerSide: Int?, _ removeLocation: Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var draftFileName: String
    @State private var draftSide: JXLItemLongerSideChoice
    @State private var draftRemoveLocation: Bool

    init(
        item: JXLQueueItem,
        onSave: @escaping (_ fileName: String, _ longerSide: Int?, _ removeLocation: Bool) -> Void
    ) {
        self.item = item
        self.onSave = onSave
        _draftFileName = State(initialValue: item.effectiveOutputFilename)
        _draftSide = State(initialValue: JXLItemLongerSideChoice(pixelLimit: item.options.longerSide))
        _draftRemoveLocation = State(initialValue: item.options.removeLocation)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("File name") {
                    TextField("File name", text: $draftFileName)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit { saveAndDismiss() }
                        .accessibilityLabel("File name")
                        .accessibilityHint("Edits the output file name for this image.")
                        .accessibilityIdentifier("jxl-details-filename")
                }

                if item.isStillConverterItem {
                    Section("Longer side") {
                        Picker("Longer side", selection: $draftSide) {
                            ForEach(JXLItemLongerSideChoice.allCases) { choice in
                                Text(choice.label).tag(choice)
                            }
                        }
                        .modifier(JXLAdaptiveSegmentedPickerStyle())
                        .labelsHidden()
                        .accessibilityLabel("Longer side")
                        .accessibilityHint("Selects maximum pixel size for the longer edge of this image.")
                        .accessibilityIdentifier("jxl-details-longer-side")
                    }

                    Section {
                        Toggle("Remove location", isOn: $draftRemoveLocation)
                            .accessibilityHint("Strips GPS coordinates from this converted image.")
                            .accessibilityIdentifier("jxl-details-remove-location")
                    }
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("Image details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .accessibilityHint("Closes image details without saving changes.")
                        .accessibilityIdentifier("jxl-details-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { saveAndDismiss() }
                        .fontWeight(.semibold)
                        .accessibilityHint("Saves changes and re-encodes if options changed.")
                        .accessibilityIdentifier("jxl-details-save")
                }
            }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationSizing(.form)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-details-sheet")
    }

    private func saveAndDismiss() {
        let nextSide = item.isStillConverterItem ? draftSide.pixelLimit : item.options.longerSide
        let nextRemoveLocation = item.isStillConverterItem ? draftRemoveLocation : item.options.removeLocation
        onSave(draftFileName, nextSide, nextRemoveLocation)
        dismiss()
    }
}
