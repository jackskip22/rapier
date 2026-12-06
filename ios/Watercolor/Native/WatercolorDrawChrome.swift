// SPDX-License-Identifier: AGPL-3.0-only
// Native Liquid Glass draw-mode chrome: top "Watercolor" tool switcher menu backed by RapierControls,
// quiet zoom/fit pill, and native selection toolbar + inspector sheets.
import SwiftUI
import UIKit

// MARK: - Top Title Tool Switcher Menu ("Watercolor" default)

@available(iOS 26.0, *)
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
                // Untitled sections render crisp native dividers without tall header rows so all carried tools fit on iPhone and iPad.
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

// MARK: - Quiet Zoom Pill (appears when zoomed != 100%, taps back to Fit)

@available(iOS 26.0, *)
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

// MARK: - Native Selection Bar (replaces web .rapier-draw-menu under nativeChrome)

@available(iOS 26.0, *)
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
        HStack(spacing: 4) {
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
                        .frame(height: 40)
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
                            .frame(width: 40, height: 40)
                    }
                    .accessibilityLabel(selection.asDrawn ? "Clean shape" : "As drawn")
                    .accessibilityHint("Switches between freehand and cleaned geometry")
                    .accessibilityIdentifier("wc-selection-clean")
                }

                Button(action: onOpenStyle) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 16, weight: .medium))
                        .frame(width: 40, height: 40)
                }
                .accessibilityLabel("Style")
                .accessibilityHint("Opens color, width, and opacity settings")
                .accessibilityIdentifier("wc-selection-style")

                if selection.count == 1 && !selection.isPaint {
                    Button(action: onEditLabel) {
                        Image(systemName: "textformat")
                            .font(.system(size: 16, weight: .medium))
                            .frame(width: 40, height: 40)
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
                        .frame(width: 40, height: 40)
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
                        .frame(width: 40, height: 40)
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
                        .frame(width: 40, height: 40)
                }
                .accessibilityLabel("Delete")
                .accessibilityHint("Deletes the selection")
                .accessibilityIdentifier("wc-select-delete")
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .padding(.horizontal, 8)
        .glassEffect(barGlass, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-selection-bar")
    }
}

// MARK: - Selection Style Inspector Sheet

@available(iOS 26.0, *)
struct WatercolorSelectionStyleSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var opacity: Double = 1.0
    @State private var nib: Double = 9.0
    @State private var chosenColor: Color = .primary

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
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("Opacity").font(.subheadline.weight(.medium))
                            Spacer()
                            Text("\(Int((opacity * 100).rounded()))%")
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Slider(value: $opacity, in: 0.05...1.0, step: 0.01) {
                            Text("Opacity")
                        }
                        .onChange(of: opacity) { _, next in
                            Task { await store.invoke("selection.opacity", .number(next)) }
                        }
                        .accessibilityValue("\(Int((opacity * 100).rounded())) percent")
                        .accessibilityHint("Adjusts selection opacity")
                        .accessibilityIdentifier("wc-selection-opacity")
                    }

                    if info?.isPaint != true {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Color").font(.subheadline.weight(.medium))
                                Spacer()
                                ColorPicker("Custom color", selection: $chosenColor, supportsOpacity: false)
                                    .labelsHidden()
                                    .accessibilityLabel("Custom color")
                                    .accessibilityHint("Chooses a custom color for the selection")
                                    .onChange(of: chosenColor) { _, next in
                                        if let hex = WatercolorStateDecoders.hexString(from: next) {
                                            Task { await store.invoke("selection.ink", .string(hex)) }
                                        }
                                    }
                            }
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 34), spacing: 10)], spacing: 10) {
                                ForEach(Self.vectorPalette, id: \.hex) { swatch in
                                    Button {
                                        Task { await store.invoke("selection.ink", .string(swatch.hex)) }
                                    } label: {
                                        Circle()
                                            .fill(NativeSwatchColor.color(fromHex: swatch.hex))
                                            .overlay(Circle().strokeBorder(Color.primary.opacity(0.22), lineWidth: 1))
                                            .frame(width: 30, height: 30)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(swatch.name)
                                    .accessibilityHint("Sets selection color to \(swatch.name)")
                                }
                            }
                        }

                        if info?.isText != true {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text("Width").font(.subheadline.weight(.medium))
                                    Spacer()
                                    Text("\(Int(nib.rounded())) pt")
                                        .font(.subheadline.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                                Slider(value: $nib, in: 2...24, step: 1)
                                    .onChange(of: nib) { _, next in
                                        Task { await store.invoke("selection.nib", .number(next)) }
                                    }
                                    .accessibilityLabel("Width")
                                    .accessibilityValue("\(Int(nib.rounded())) points")
                                    .accessibilityHint("Adjusts stroke width")
                                    .accessibilityIdentifier("wc-selection-nib")
                            }
                        }
                    }

                    Divider()

                    HStack(spacing: 10) {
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
                .padding(20)
            }
            .navigationTitle("Style")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes style settings")
                        .accessibilityIdentifier("wc-selection-style-done")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-selection-style-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            if let info = store.selectionInfo {
                opacity = max(0.05, min(1.0, info.opacity))
                nib = Double(max(2, min(24, info.nib)))
                if !info.ink.isEmpty {
                    chosenColor = NativeSwatchColor.color(fromHex: info.ink)
                }
            }
        }
    }
}

// MARK: - Native Label / Text Editor Sheet

@available(iOS 26.0, *)
struct WatercolorLabelEditSheet: View {
    var store: ControlStore
    let initialText: String
    let isNewText: Bool
    var pendingEdit: WatercolorTextEditRequest? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var committed = false

    var body: some View {
        let adding = pendingEdit?.isNew ?? isNewText
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                TextField("Text", text: $text, axis: .vertical)
                    .lineLimit(2...6)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel(adding ? "New text" : "Text")
                    .accessibilityHint("Enter words to show on the painting")
                    .accessibilityIdentifier("wc-label-edit-field")

                Button(adding ? "Place" : "Save") {
                    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    committed = true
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
                .buttonStyle(.borderedProminent)
                .disabled(adding && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityHint(adding ? "Places the text on the painting" : "Saves changes to the text")
                .accessibilityIdentifier("wc-label-edit-save")

                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle(adding ? "Add Text" : "Edit Text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes without saving text changes")
                        .accessibilityIdentifier("wc-label-edit-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-label-edit-sheet")
        .presentationDetents([.medium])
        .watercolorPresentationSurface()
        .onAppear {
            text = pendingEdit?.initialText ?? initialText
        }
        .onDisappear {
            if let pendingEdit, !committed {
                Task {
                    await store.resolveTextEdit(requestId: pendingEdit.requestId, accepted: false, text: "")
                }
            }
        }
    }
}
