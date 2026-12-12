// SPDX-License-Identifier: MIT
// The one question before converting: Exact or Smaller. Everything else waits under Advanced,
// and Settings opens the same converter controls from the library at any time.
import SwiftUI

/// Keeps native segmented controls at standard Dynamic Type sizes and switches to a clean menu picker
/// at Accessibility sizes (`AX1`–`AX5`) so multi-option segment titles never truncate.
struct JXLAdaptiveSegmentedPickerStyle: ViewModifier {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @ViewBuilder
    func body(content: Content) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            content.pickerStyle(.menu)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}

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
        _detent = State(initialValue: wide ? .large : .fraction(0.72))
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
        .onAppear {
            if wide || dynamicTypeSize.isAccessibilitySize {
                detent = .large
            }
        }
        .onChange(of: dynamicTypeSize) { _, updated in
            if updated.isAccessibilitySize {
                detent = .large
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
            .accessibilityHint("Shows or hides quality, effort, size limit, scale, location, progressive, and automatic conversion settings.")

            if showingAdvanced {
                JXLConverterSettingsCard(convertVM: convertVM)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
    }
}

/// Converter settings sheet reachable directly from the library toolbar (`More -> Settings`),
/// presenting the same mode choices, encoder controls, and automatic conversion switches.
struct JXLSettingsSheet: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel
    @Namespace private var glass
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var tileLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(spacing: 14))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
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

                    JXLConverterSettingsCard(convertVM: convertVM)
                }
                .padding(.horizontal, 24)
                .padding(.top, 16)
                .padding(.bottom, 24)
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        dismiss()
                    }
                    .accessibilityIdentifier("jxl-settings-done")
                }
            }
        }
        .presentationSizing(.form)
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-settings-sheet")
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
}

struct JXLConverterSettingsCard: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @State private var showingEffort10Alert = false
    @State private var draftEffort: Double
    @State private var isDraggingEffort = false

    init(convertVM: PlaceholderConvertViewModel) {
        self.convertVM = convertVM
        _draftEffort = State(initialValue: Double(convertVM.effort))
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

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            qualityNumberControl
            effortControl
            sizeLimitControl
            longerSideControl
            removeLocationControl
            progressiveControl
            autoConvertControl
            deleteVerifiedOriginalsControl
            keepScreenAwakeControl
            jpegXLAlbumControl
        }
        .padding(18)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 22)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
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
        .onChange(of: convertVM.effort) { _, updated in
            if !isDraggingEffort {
                draftEffort = Double(updated)
            }
        }
    }

    private var qualityNumberControl: some View {
        VStack(alignment: .leading, spacing: 8) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Quality number")
                    Spacer()
                    Text(qualityReadout)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Quality number")
                    Text(qualityReadout)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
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
                .modifier(JXLAdaptiveSegmentedPickerStyle())
                .labelsHidden()
                .accessibilityLabel("Size limit")
                .accessibilityHint("Selects the maximum file size target.")
                .accessibilityIdentifier("jxl-size-limit-picker")
            }
        }
    }

    private var longerSideControl: some View {
        VStack(alignment: .leading, spacing: 8) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Longer side")
                    Spacer()
                    Text(convertVM.longerSide == .original ? "Original" : "\(convertVM.longerSide.rawValue) px")
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Longer side")
                    Text(convertVM.longerSide == .original ? "Original" : "\(convertVM.longerSide.rawValue) px")
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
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
            .modifier(JXLAdaptiveSegmentedPickerStyle())
            .labelsHidden()
            .accessibilityLabel("Longer side")
            .accessibilityHint("Chooses original dimensions or downscales the longer edge.")
            .accessibilityIdentifier("jxl-longer-side-picker")
        }
    }

    /// Off by default, last in Settings (his 9 Dec words: "an off by default switch hidden away").
    private var jpegXLAlbumControl: some View {
        Toggle(
            "JPEG XL album",
            isOn: Binding(
                get: { convertVM.fileIntoJPEGXLAlbum },
                set: { on in Task { await convertVM.setFileIntoJPEGXLAlbum(on) } }
            )
        )
        .accessibilityHint("Adds every JPEG XL you save to Photos to a JPEG XL album.")
        .accessibilityIdentifier("jxl-album-toggle")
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

    private var autoConvertControl: some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle(
                "Convert new pictures to JPEG XL",
                isOn: Binding(
                    get: { convertVM.convertNewPictures },
                    set: { convertVM.setConvertNewPictures($0) }
                )
            )
            .accessibilityHint("Converts newly saved images and screenshots to JPEG XL.")
            .accessibilityIdentifier("jxl-auto-convert-toggle")

            Text("Saved images and screenshots.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if convertVM.convertNewPictures {
                Toggle(
                    "Include camera photos",
                    isOn: Binding(
                        get: { convertVM.includeCameraPhotos },
                        set: { convertVM.setIncludeCameraPhotos($0) }
                    )
                )
                .padding(.leading, 16)
                .accessibilityHint("Also converts new photos taken with Camera.")
                .accessibilityIdentifier("jxl-auto-camera-toggle")
            }
        }
    }

    private var deleteVerifiedOriginalsControl: some View {
        Toggle(
            "Delete originals after a verified conversion",
            isOn: Binding(
                get: { convertVM.deleteVerifiedOriginals },
                set: { convertVM.setDeleteVerifiedOriginals($0) }
            )
        )
        .accessibilityHint("Asks through iOS to delete original photos after each JPEG XL copy is saved and verified.")
        .accessibilityIdentifier("jxl-auto-delete-originals-toggle")
    }

    private var keepScreenAwakeControl: some View {
        Toggle(
            "Keep screen awake",
            isOn: Binding(
                get: { convertVM.keepScreenAwake },
                set: { convertVM.setKeepScreenAwake($0) }
            )
        )
        .accessibilityHint("Keeps the screen on during large imports and high-effort batches, and lets it sleep when work finishes.")
        .accessibilityIdentifier("jxl-keep-awake-toggle")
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
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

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
                .strokeBorder(
                    selected ? Color.accentColor : Color.primary.opacity(colorSchemeContrast == .increased ? 0.35 : 0),
                    lineWidth: selected ? (colorSchemeContrast == .increased ? 2.5 : 2) : (colorSchemeContrast == .increased ? 1 : 0)
                )
        }
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
        .accessibilityHint(mode == .exact
            ? "Selects lossless conversion with no pixels changed."
            : "Selects visually high quality conversion for much smaller files.")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("jxl-mode-\(mode.rawValue)")
    }
}
