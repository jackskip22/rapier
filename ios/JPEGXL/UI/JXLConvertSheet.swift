// SPDX-License-Identifier: MIT
// The one question before converting: Exact or Smaller. Everything else waits under Advanced.
import SwiftUI

struct JXLConvertSheet: View {
    /// Nil when the number is not known yet (a folder was picked).
    let count: Int?
    /// Opened from a wide window (iPad, an open Duo), where the sheet is a card in the middle: it takes its full
    /// height there, so Advanced and Convert never overlap.
    let wide: Bool
    @ObservedObject var convertVM: PlaceholderConvertViewModel
    let onConvert: () -> Void

    @State private var showingAdvanced = false
    @State private var showingAbout = false
    @State private var showingEffort10Alert = false
    @State private var draftEffort: Double
    @State private var isDraggingEffort = false
    @State private var detent: PresentationDetent
    @Namespace private var glass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Side by side at ordinary text sizes, and stacked at accessibility sizes.
    private var tileLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(spacing: 14))
    }

    init(
        count: Int?,
        wide: Bool,
        convertVM: PlaceholderConvertViewModel,
        onConvert: @escaping () -> Void
    ) {
        self.count = count
        self.wide = wide
        self.convertVM = convertVM
        self.onConvert = onConvert
        _draftEffort = State(initialValue: Double(convertVM.effort))
        _detent = State(initialValue: wide ? .large : .fraction(0.72))
    }

    private var displayedEffort: Int {
        isDraggingEffort ? Int(draftEffort.rounded()) : convertVM.effort
    }

    private var qualityReadout: String {
        let number = convertVM.qualityNumber
        if let preset = JXLWords.qualityPresetName(for: number) {
            return "\(number) \u{00B7} \(preset)"
        }
        return "\(number)"
    }

    private var subtitleWords: String {
        convertVM.removeLocation
            ? "Names and dates stay as they are. Places are removed."
            : "Names, dates and places stay as they are."
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(count.map { "Convert \(JXLWords.photos($0))" } ?? "Convert")
                            .font(.largeTitle.weight(.bold))
                        Spacer(minLength: 8)
                        Button {
                            showingAbout = true
                        } label: {
                            Label("About JPEG XL", systemImage: "info.circle")
                                .labelStyle(.iconOnly)
                                .font(.title2)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.circle)
                        .accessibilityLabel("About JPEG XL")
                        .accessibilityHint("Explains Exact, Smaller, quality numbers, effort, and advanced options.")
                        .accessibilityIdentifier("jxl-convert-about")
                    }
                    Text(subtitleWords)
                        .font(.body)
                        .foregroundStyle(.secondary)
                }

                GlassEffectContainer(spacing: 14) {
                    tileLayout {
                        ForEach(JXLConvertMode.allCases) { choice in
                            JXLModeTile(mode: choice, selected: convertVM.mode == choice)
                                .glassEffectID(choice, in: glass)
                                .onTapGesture {
                                    selectModeChoice(choice)
                                }
                                .accessibilityAction {
                                    selectModeChoice(choice)
                                }
                        }
                    }
                }
                .sensoryFeedback(.selection, trigger: convertVM.mode)

                advancedSection
            }
            .padding(.horizontal, 24)
            .padding(.top, 24)
            .padding(.bottom, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaBar(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                Button {
                    onConvert()
                } label: {
                    Text("Convert")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .padding(.horizontal, 24)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .accessibilityHint("Starts converting the selected photos to JPEG XL.")
                .accessibilityIdentifier("jxl-convert")
            }
        }
        .presentationDetents(
            wide || dynamicTypeSize.isAccessibilitySize ? [.large] : [.fraction(0.72), .large],
            selection: $detent
        )
        .presentationSizing(.form)
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-convert-sheet")
        .sheet(isPresented: $showingAbout) {
            JXLConverterAboutSheet()
        }
        .alert("Effort 10", isPresented: $showingEffort10Alert) {
            Button("Use effort 10") {
                convertVM.setEffort(10)
                draftEffort = 10
            }
            Button("Cancel", role: .cancel) {
                convertVM.setEffort(9)
                draftEffort = 9
            }
        } message: {
            Text(JXLConverterPreferences.slowEffortWarning)
        }
        .onAppear {
            if wide || dynamicTypeSize.isAccessibilitySize {
                detent = .large
            }
        }
        .onChange(of: convertVM.effort) { _, updated in
            if !isDraggingEffort {
                draftEffort = Double(updated)
            }
        }
    }

    private func selectModeChoice(_ choice: JXLConvertMode) {
        if reduceMotion {
            convertVM.selectMode(choice)
        } else {
            withAnimation(.spring(duration: 0.3)) {
                convertVM.selectMode(choice)
            }
        }
    }

    private var advancedSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            Button {
                if reduceMotion {
                    showingAdvanced.toggle()
                    if showingAdvanced {
                        detent = .large
                    }
                } else {
                    withAnimation(.snappy(duration: 0.28)) {
                        showingAdvanced.toggle()
                        if showingAdvanced {
                            detent = .large
                        }
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    Text("Advanced")
                        .font(.headline)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 8)
                    if !showingAdvanced, let summary = convertVM.advancedSummary {
                        Text(summary)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(showingAdvanced ? 90 : 0))
                }
                .padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("jxl-advanced")
            .accessibilityValue(showingAdvanced ? "Expanded" : "Collapsed")
            .accessibilityHint("Shows or hides quality, effort, size limit, scale, location, and progressive settings.")

            if showingAdvanced {
                VStack(alignment: .leading, spacing: 20) {
                    qualityNumberControl
                    effortControl
                    sizeLimitControl
                    longerSideControl
                    removeLocationControl
                    progressiveControl
                }
                .padding(18)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    private var qualityNumberControl: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Quality number")
                Spacer()
                Text(qualityReadout)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 10) {
                Text("Small")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Slider(
                    value: Binding(
                        get: { Double(convertVM.qualityNumber) },
                        set: { convertVM.setQualityNumber(Int($0.rounded())) }
                    ),
                    in: 1...100,
                    step: 1
                )
                .tint(Color.accentColor)
                .accessibilityLabel("Quality number")
                .accessibilityValue("\(convertVM.qualityNumber)")
                .accessibilityHint("Adjusts visual quality from 1 for smallest size to 100 for lossless.")
                .accessibilityIdentifier("jxl-quality-slider")
                Text("Best")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var effortControl: some View {
        let shown = displayedEffort
        let trackTint: Color = shown == 10 ? .red : (shown == 9 ? .orange : .accentColor)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Effort")
                Spacer()
                Text("\(shown)")
                    .monospacedDigit()
                    .foregroundStyle(shown == 10 ? Color.red : (shown == 9 ? Color.orange : Color.secondary))
            }
            HStack(spacing: 10) {
                Text("Fast")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Slider(
                    value: Binding(
                        get: { isDraggingEffort ? draftEffort : Double(convertVM.effort) },
                        set: { newValue in
                            draftEffort = newValue
                            let rounded = Int(newValue.rounded())
                            if !isDraggingEffort {
                                commitEffortChoice(rounded)
                            }
                        }
                    ),
                    in: 1...10,
                    step: 1,
                    onEditingChanged: { editing in
                        isDraggingEffort = editing
                        if !editing {
                            commitEffortChoice(Int(draftEffort.rounded()))
                        }
                    }
                )
                .tint(trackTint)
                .accessibilityLabel("Effort")
                .accessibilityValue("\(shown)")
                .accessibilityHint("Adjusts encoding effort from 1 for fastest speed to 10 for smallest files.")
                .accessibilityIdentifier("jxl-effort-slider")
                Text("Small")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if shown == 10 {
                Text(JXLConverterPreferences.slowEffortWarning)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("jxl-effort-warning")
            } else if shown == 9 {
                Text("Effort 9 is slow and saves a little more.")
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("jxl-effort-warning")
            } else {
                Text("Higher takes longer and saves a little more.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var sizeLimitControl: some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle(
                "Size limit",
                isOn: Binding(
                    get: { convertVM.sizeLimitEnabled },
                    set: { convertVM.setSizeLimitEnabled($0) }
                )
            )
            .accessibilityHint("Caps each converted file at a target file size.")
            .accessibilityIdentifier("jxl-size-limit-toggle")

            if convertVM.sizeLimitEnabled {
                Picker(
                    "Size limit",
                    selection: Binding(
                        get: { convertVM.sizeLimitChoice },
                        set: { convertVM.setSizeLimitChoice($0) }
                    )
                ) {
                    ForEach(JXLSizeLimitChoice.allCases) { choice in
                        Text(choice.label).tag(choice)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityLabel("Size limit")
                .accessibilityHint("Selects the maximum file size target.")
                .accessibilityIdentifier("jxl-size-limit-picker")
            }
        }
    }

    private var longerSideControl: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Longer side")
                Spacer()
                Text(convertVM.longerSide == .original ? "Original" : "\(convertVM.longerSide.rawValue) px")
                    .font(.subheadline)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
            Picker(
                "Longer side",
                selection: Binding(
                    get: { convertVM.longerSide },
                    set: { convertVM.setLongerSide($0) }
                )
            ) {
                ForEach(JXLLongerSideChoice.allCases) { side in
                    Text(side.label).tag(side)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityLabel("Longer side")
            .accessibilityHint("Chooses original dimensions or downscales the longer edge.")
            .accessibilityIdentifier("jxl-longer-side-picker")
        }
    }

    private var removeLocationControl: some View {
        Toggle(
            "Remove location",
            isOn: Binding(
                get: { convertVM.removeLocation },
                set: { convertVM.setRemoveLocation($0) }
            )
        )
        .accessibilityHint("Strips GPS coordinates while keeping capture dates and camera metadata.")
        .accessibilityIdentifier("jxl-remove-location-toggle")
    }

    private var progressiveControl: some View {
        Toggle(
            "Progressive",
            isOn: Binding(
                get: { convertVM.progressive },
                set: { convertVM.setProgressive($0) }
            )
        )
        .accessibilityHint("Encodes a progressive preview pass so large images appear early while loading.")
        .accessibilityIdentifier("jxl-progressive-toggle")
    }

    private func commitEffortChoice(_ chosen: Int) {
        let clamped = min(10, max(1, chosen))
        if clamped == 10 && convertVM.effort != 10 {
            showingEffort10Alert = true
        } else {
            convertVM.setEffort(clamped)
            draftEffort = Double(clamped)
        }
    }
}

struct JXLModeTile: View {
    let mode: JXLConvertMode
    let selected: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: mode.symbol)
                .symbolVariant(selected ? .fill : .none)
                .font(.title2)
                .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
            Spacer(minLength: 0)
            Text(mode.title)
                .font(.title3.weight(.semibold))
            Text(mode.detail)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 156, alignment: .topLeading)
        .contentShape(.rect(cornerRadius: 24))
        .glassEffect(selected ? .regular.tint(Color.accentColor.opacity(0.22)).interactive() : .regular.interactive(),
                     in: .rect(cornerRadius: 24))
        .overlay {
            RoundedRectangle(cornerRadius: 24)
                .strokeBorder(Color.accentColor, lineWidth: selected ? 2 : 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint(mode == .exact
            ? "Selects lossless conversion with no pixels changed."
            : "Selects visually high quality conversion for much smaller files.")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("jxl-mode-\(mode.rawValue)")
    }
}
