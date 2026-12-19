// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit


struct WatercolorToolMenu: View {
    var store: ControlStore
    let onChooseTool: (String) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    static let sectionOrder: [String] = ["Paint", "Vector", "Tools"]

    private var activeId: String {
        store.activeDrawTool
    }

    private var options: [ControlOptionDescriptor] {
        guard let control = store.control(id: "drawTool") else { return [] }
        return store.options(for: control)
    }

    private var activeOption: ControlOptionDescriptor? {
        options.first { $0.id == activeId } ?? options.first
    }

    static func shownLabel(_ option: ControlOptionDescriptor) -> String {
        option.label
    }

    private var groupedSections: [(title: String, items: [ControlOptionDescriptor])] {
        let opts = options
        guard !opts.isEmpty else { return [] }
        var sections: [(String, [ControlOptionDescriptor])] = []
        for title in Self.sectionOrder {
            let matching = opts.filter { ($0.section ?? "Tools") == title }
            if !matching.isEmpty {
                sections.append((title, matching))
            }
        }
        let known = Set(Self.sectionOrder)
        let extras = opts.filter { !known.contains($0.section ?? "Tools") }
        if !extras.isEmpty {
            sections.append(("More", extras))
        }
        return sections
    }

    var body: some View {
        let title = activeOption.map(Self.shownLabel) ?? "Watercolor"
        let symbol = activeOption?.symbol ?? "drop.halffull"
        let sections = groupedSections

        Menu {
            ForEach(sections, id: \.title) { section in
                Section {
                    ForEach(section.items) { option in
                        Button {
                            onChooseTool(option.id)
                        } label: {
                            if option.id == activeId {
                                Label(Self.shownLabel(option), systemImage: "checkmark")
                            } else {
                                Label(Self.shownLabel(option), systemImage: option.symbol ?? "circle")
                            }
                        }
                        .accessibilityHint("Switches to \(Self.shownLabel(option))")
                        .accessibilityIdentifier("wc-tool-option-\(option.id)")
                    }
                }
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.subheadline.weight(.semibold))
                Text(title)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.primary)
            .frame(minHeight: 34)
        }
        .buttonStyle(.glass(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark)))
        .accessibilityLabel("\(title), choose tool")
        .accessibilityHint("Opens the painting and drawing tool menu")
        .accessibilityIdentifier("wc-tool-menu")
        .accessibilityShowsLargeContentViewer {
            Label(title, systemImage: symbol)
        }
    }
}


struct WatercolorZoomFitPill: View {
    var store: ControlStore
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let pct = store.zoomPercent
        if pct != 100 {
            Button {
                Task { await store.invoke("zoom", .string("fit")) }
            } label: {
                HStack(spacing: 4) {
                    Text("\(pct)%")
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                    Text("Fit")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                }
                .foregroundStyle(.primary)
                .frame(minHeight: 34)
            }
            .buttonStyle(.glass(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark)))
            .accessibilityLabel("Zoom \(pct) percent, fit paper")
            .accessibilityHint("Resets canvas zoom to fit the window")
            .accessibilityIdentifier("wc-zoom-fit")
            .accessibilityShowsLargeContentViewer {
                Label("\(pct)% Fit", systemImage: "arrow.up.left.and.down.right.magnifyingglass")
            }
        }
    }
}


struct WatercolorSelectionBar: View {
    var store: ControlStore
    let selection: WatercolorSelectionInfo
    let onOpenStyle: () -> Void
    let onEditLabel: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private var barGlass: Glass {
        WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: true)
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            selectionActionsRow
            ScrollView(.horizontal, showsIndicators: false) {
                selectionActionsRow
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .glassEffect(barGlass, in: .capsule)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-selection-bar")
    }

    private var selectionActionsRow: some View {
        HStack(spacing: 2) {
            if selection.count > 1 {
                Text("\(selection.count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.primary.opacity(0.12), in: .capsule)
                    .accessibilityIdentifier("wc-selection-count")
            }

            if selection.locked {
                Button {
                    Task { await store.invoke("selection.arrange", .string("unlock")) }
                } label: {
                    Label("Unlock", systemImage: "lock.open")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Unlocks the selected item")
                .accessibilityIdentifier("wc-selection-unlock")
            } else {
                if selection.canToggleClean {
                    Button {
                        Task { await store.invoke("selection.toggleClean") }
                    } label: {
                        Image(systemName: selection.asDrawn ? "sparkles" : "scribble")
                            .font(.system(size: 16, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(selection.asDrawn ? "Clean shape" : "As drawn")
                    .accessibilityHint("Switches between freehand and cleaned geometry")
                    .accessibilityIdentifier("wc-selection-clean")
                }

                Button(action: onOpenStyle) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 16, weight: .medium))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Style")
                .accessibilityHint("Opens color, width, and opacity settings")
                .accessibilityIdentifier("wc-selection-style")

                if selection.count == 1 && !selection.isPaint {
                    Button(action: onEditLabel) {
                        Image(systemName: "textformat")
                            .font(.system(size: 16, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(selection.isText ? "Edit text" : "Label")
                    .accessibilityHint(selection.isText ? "Edits the selected text" : "Adds or edits a label on the shape")
                    .accessibilityIdentifier("wc-selection-label")
                }

                Button {
                    Task { await store.invoke("selection.duplicate") }
                } label: {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 16, weight: .medium))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Duplicate")
                .accessibilityHint("Duplicates the selection")
                .accessibilityIdentifier("wc-selection-duplicate")

                Menu {
                    Button("Bring to Front", systemImage: "square.3.layers.3d.top.filled") {
                        Task { await store.invoke("selection.arrange", .string("front")) }
                    }
                    Button("Bring Forward", systemImage: "arrow.up") {
                        Task { await store.invoke("selection.arrange", .string("forward")) }
                    }
                    Button("Send Backward", systemImage: "arrow.down") {
                        Task { await store.invoke("selection.arrange", .string("backward")) }
                    }
                    Button("Send to Back", systemImage: "square.3.layers.3d.bottom.filled") {
                        Task { await store.invoke("selection.arrange", .string("back")) }
                    }
                    Divider()
                    Button("Flip Horizontal", systemImage: "arrow.left.and.right.righttriangle.left.righttriangle.right") {
                        Task { await store.invoke("selection.flip", .string("x")) }
                    }
                    Button("Flip Vertical", systemImage: "arrow.up.and.down.righttriangle.up.righttriangle.down") {
                        Task { await store.invoke("selection.flip", .string("y")) }
                    }
                    if selection.canGroup || selection.grouped {
                        Divider()
                        if selection.canGroup {
                            Button("Group", systemImage: "rectangle.3.group") {
                                Task { await store.invoke("selection.arrange", .string("group")) }
                            }
                        }
                        if selection.grouped {
                            Button("Ungroup", systemImage: "rectangle.on.rectangle.slash") {
                                Task { await store.invoke("selection.arrange", .string("ungroup")) }
                            }
                        }
                    }
                    Divider()
                    Button("Lock", systemImage: "lock") {
                        Task { await store.invoke("selection.arrange", .string("lock")) }
                    }
                } label: {
                    Image(systemName: "square.3.layers.3d")
                        .font(.system(size: 16, weight: .medium))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Arrange")
                .accessibilityHint("Opens layer order, flip, group, and lock actions")
                .accessibilityIdentifier("wc-selection-arrange")

                Button(role: .destructive) {
                    Task { await store.invoke("selection.delete") }
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(.red)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Delete")
                .accessibilityHint("Deletes the selection")
                .accessibilityIdentifier("wc-select-delete")
            }
        }
        .padding(.horizontal, 6)
    }
}


struct WatercolorSelectionStyleSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var opacity: Double
    @State private var nib: Double
    @State private var chosenColor: Color

    init(store: ControlStore) {
        self.store = store
        let info = store.selectionInfo
        let initialOpacity = info.map { max(0.05, min(1.0, $0.opacity)) } ?? 1.0
        let initialNib = info.map { Double(max(2, min(24, $0.nib))) } ?? 9.0
        let initialColor: Color
        if let ink = info?.ink, !ink.isEmpty {
            initialColor = NativeSwatchColor.color(fromHex: ink)
        } else {
            initialColor = .primary
        }
        _opacity = State(initialValue: initialOpacity)
        _nib = State(initialValue: initialNib)
        _chosenColor = State(initialValue: initialColor)
    }

    static let vectorPalette: [(name: String, hex: String)] = [
        ("Ink", "#1C1C1E"),
        ("Slate", "#4A5568"),
        ("Crimson", "#C53030"),
        ("Vermilion", "#DD6B20"),
        ("Ochre", "#D69E2E"),
        ("Forest", "#2F855A"),
        ("Teal", "#2C7A7B"),
        ("Ultramarine", "#2B6CB0"),
        ("Indigo", "#5A67D8"),
        ("Violet", "#805AD5"),
        ("Magenta", "#B83280"),
        ("Paper White", "#FAF9F6"),
    ]

    var body: some View {
        let info = store.selectionInfo
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    WatercolorSliderRow(
                        title: "Opacity",
                        value: $opacity,
                        in: 0.05...1.0,
                        step: 0.01,
                        readout: "\(Int((opacity * 100).rounded()))%",
                        accessibilityValue: "\(Int((opacity * 100).rounded())) percent",
                        accessibilityHint: "Adjusts selection opacity",
                        accessibilityIdentifier: "wc-selection-opacity"
                    )
                    .onChange(of: opacity) { _, next in
                        if let current = store.selectionInfo?.opacity, abs(current - next) < 0.005 {
                            return
                        }
                        Task { await store.invoke("selection.opacity", .number(next)) }
                    }

                    if info?.isPaint != true {
                        let currentInk = (info?.ink ?? "").lowercased()
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Color").font(.subheadline.weight(.medium))
                                Spacer()
                                ColorPicker("Custom color", selection: $chosenColor, supportsOpacity: false)
                                    .labelsHidden()
                                    .frame(minWidth: 44, minHeight: 44)
                                    .accessibilityLabel("Custom color")
                                    .accessibilityHint("Chooses a custom color for the selection")
                                    .onChange(of: chosenColor) { _, next in
                                        if let hex = WatercolorStateDecoders.hexString(from: next),
                                           !Self.isSwatchSelected(swatchHex: hex, activeInk: store.selectionInfo?.ink ?? "") {
                                            Task { await store.invoke("selection.ink", .string(hex)) }
                                        }
                                    }
                            }
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 8)], spacing: 8) {
                                ForEach(Self.vectorPalette, id: \.hex) { swatch in
                                    let isSelected = Self.isSwatchSelected(swatchHex: swatch.hex, activeInk: currentInk)
                                    Button {
                                        Task { await store.invoke("selection.ink", .string(swatch.hex)) }
                                    } label: {
                                        WatercolorSwatch(hex: swatch.hex, selected: isSelected, unavailable: false)
                                    }
                                    .buttonStyle(.plain)
                                    .hoverEffect(.highlight)
                                    .frame(width: 44, height: 44)
                                    .accessibilityLabel(swatch.name)
                                    .accessibilityHint("Sets selection color to \(swatch.name)")
                                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                                    .accessibilityIdentifier("wc-selection-swatch-\(swatch.name.lowercased().replacingOccurrences(of: " ", with: "-"))")
                                }
                            }
                        }

                        if info?.isText != true {
                            WatercolorSliderRow(
                                title: "Width",
                                value: $nib,
                                in: 2...24,
                                step: 1,
                                readout: "\(Int(nib.rounded())) pt",
                                accessibilityValue: "\(Int(nib.rounded())) points",
                                accessibilityHint: "Adjusts stroke width",
                                accessibilityIdentifier: "wc-selection-nib"
                            )
                            .onChange(of: nib) { _, next in
                                if let current = store.selectionInfo?.nib, Double(current) == next {
                                    return
                                }
                                Task { await store.invoke("selection.nib", .number(next)) }
                            }
                        }
                    }

                    Divider()

                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { transformButtons }
                        VStack(alignment: .leading, spacing: 8) { transformButtons }
                    }
                }
                .padding(20)
            }
            .navigationTitle("Style")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes style settings")
                        .accessibilityIdentifier("wc-selection-style-done")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-selection-style-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
    }

    nonisolated static func isSwatchSelected(swatchHex: String, activeInk: String) -> Bool {
        let normalizedSwatch = swatchHex.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normalizedInk = activeInk.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return !normalizedInk.isEmpty && normalizedSwatch == normalizedInk
    }

    @ViewBuilder
    private var transformButtons: some View {
        Button {
            Task { await store.invoke("selection.scale", .string("smaller")) }
        } label: {
            Label("Smaller", systemImage: "minus.magnifyingglass")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Scales the selection down")
        .accessibilityIdentifier("wc-selection-smaller")

        Button {
            Task { await store.invoke("selection.scale", .string("bigger")) }
        } label: {
            Label("Bigger", systemImage: "plus.magnifyingglass")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Scales the selection up")
        .accessibilityIdentifier("wc-selection-bigger")

        Button {
            Task { await store.invoke("selection.rotate", .number(15)) }
        } label: {
            Label("Turn", systemImage: "rotate.right")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Rotates the selection clockwise")
        .accessibilityIdentifier("wc-selection-rotate")
    }
}


struct WatercolorLabelEditSheet: View {
    var store: ControlStore
    let initialText: String
    let isNewText: Bool
    var pendingEdit: WatercolorTextEditRequest? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var committed = false
    @FocusState private var textFocused: Bool

    var body: some View {
        let adding = pendingEdit?.isNew ?? isNewText
        NavigationStack {
            Form {
                Section {
                    TextField("Text", text: $text, axis: .vertical)
                        .lineLimit(2...6)
                        .focused($textFocused)
                        .accessibilityLabel(adding ? "New text" : "Text")
                        .accessibilityHint("Enter words to show on the painting")
                        .accessibilityIdentifier("wc-label-edit-field")
                }

                Section {
                    Button(adding ? "Place" : "Save") {
                        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        committed = true
                        textFocused = false
                        Task {
                            if let pendingEdit {
                                await store.resolveTextEdit(requestId: pendingEdit.requestId, accepted: true, text: value)
                            } else if isNewText {
                                await store.invoke("text.place", .string(value))
                            } else {
                                await store.invoke("selection.label", .string(value))
                            }
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold)
                    .disabled(adding && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityHint(adding ? "Places the text on the painting" : "Saves changes to the text")
                    .accessibilityIdentifier("wc-label-edit-save")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(adding ? "Add Text" : "Edit Text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") {
                        textFocused = false
                        dismiss()
                    }
                    .accessibilityHint("Closes without saving text changes")
                    .accessibilityIdentifier("wc-label-edit-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-label-edit-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            text = pendingEdit?.initialText ?? initialText
        }
        .onDisappear {
            textFocused = false
            if let pendingEdit, !committed {
                Task {
                    await store.resolveTextEdit(requestId: pendingEdit.requestId, accepted: false, text: "")
                }
            }
        }
    }
}
