// SPDX-License-Identifier: MIT
import Observation
import SwiftUI
import UIKit

@MainActor
@Observable
final class JXLReduceMotion {
    static let shared = JXLReduceMotion()

    private(set) var isEnabled: Bool
    @ObservationIgnored private var notificationToken: JXLNotificationToken?

    init(center: NotificationCenter = .default) {
        self.isEnabled = UIAccessibility.isReduceMotionEnabled
        self.notificationToken = nil
        let observer = center.addObserver(
            forName: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.isEnabled = UIAccessibility.isReduceMotionEnabled
            }
        }
        self.notificationToken = JXLNotificationToken(center: center, observer: observer)
    }

    static func observeChanges(
        center: NotificationCenter = .default,
        onChange: @escaping @MainActor @Sendable (Bool) -> Void
    ) -> JXLNotificationToken {
        let observer = center.addObserver(
            forName: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil,
            queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                onChange(UIAccessibility.isReduceMotionEnabled)
            }
        }
        return JXLNotificationToken(center: center, observer: observer)
    }

    static func perform(_ animation: Animation, reduceMotion: Bool, _ body: () -> Void) {
        if reduceMotion {
            body()
        } else {
            withAnimation(animation, body)
        }
    }

    nonisolated static func interactiveGlass(_ base: Glass = .regular, reduceMotion: Bool) -> Glass {
        reduceMotion ? base : base.interactive()
    }

    static func disclosureBinding(_ isExpanded: Binding<Bool>, reduceMotion: Bool) -> Binding<Bool> {
        Binding(
            get: { isExpanded.wrappedValue },
            set: { next in
                if reduceMotion {
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) {
                        isExpanded.wrappedValue = next
                    }
                } else {
                    isExpanded.wrappedValue = next
                }
            }
        )
    }
}

extension View {
    func jxlReduceMotionDisclosure(_ reduceMotion: Bool) -> some View {
        transaction { tx in
            if reduceMotion {
                tx.animation = nil
            }
        }
    }
}

public enum JXLActionBarMetrics {
    public static let horizontalInset: CGFloat = 20
    public static let topInset: CGFloat = 10
    public static let bottomInset: CGFloat = 12
}

struct JXLBottomActionBarModifier<BarContent: View>: ViewModifier {
    let isPresented: Bool
    let maxWidth: CGFloat?
    let barContent: BarContent

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var bottomSafeAreaInset: CGFloat = 0
    @State private var hasMeasuredBottomSafeArea = false

    func body(content: Content) -> some View {
        content
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .safeAreaBar(edge: .bottom, spacing: 0) {
                if isPresented {
                    VStack(spacing: 0) {
                        barContent
                    }
                    .frame(maxWidth: maxWidth ?? .infinity)
                    .padding(.horizontal, JXLActionBarMetrics.horizontalInset)
                    .padding(.top, JXLActionBarMetrics.topInset)
                    .padding(.bottom, JXLActionBarMetrics.bottomInset)
                    .frame(maxWidth: .infinity)
                }
            }
            .onGeometryChange(for: CGFloat.self) { geo in
                geo.safeAreaInsets.bottom
            } action: { inset in
                if !hasMeasuredBottomSafeArea {
                    hasMeasuredBottomSafeArea = true
                    bottomSafeAreaInset = inset
                } else if reduceMotion {
                    bottomSafeAreaInset = inset
                } else {
                    withAnimation(.smooth(duration: 0.25)) {
                        bottomSafeAreaInset = inset
                    }
                }
            }
            .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: bottomSafeAreaInset)
            .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: isPresented)
    }
}

extension View {
    func jxlBottomActionBar<BarContent: View>(
        isPresented: Bool = true,
        maxWidth: CGFloat? = nil,
        @ViewBuilder content: () -> BarContent
    ) -> some View {
        modifier(
            JXLBottomActionBarModifier(
                isPresented: isPresented,
                maxWidth: maxWidth,
                barContent: content()
            )
        )
    }
}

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
    let count: Int?
    let wide: Bool
    var convertVM: JXLConvertViewModel
    let onConvert: () -> Void

    @State private var showingAdvanced = false
    @State private var showingAbout = false
    @State private var detent: PresentationDetent
    @Namespace private var glass
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var tileLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(spacing: 14))
    }

    init(
        count: Int?,
        wide: Bool,
        convertVM: JXLConvertViewModel,
        onConvert: @escaping () -> Void
    ) {
        self.count = count
        self.wide = wide
        self.convertVM = convertVM
        self.onConvert = onConvert
        _detent = State(initialValue: wide ? .large : .fraction(0.72))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(alignment: .center, spacing: 10) {
                    Text(count.map { String(localized: "Convert \($0) photos") } ?? String(localized: "Convert"))
                        .font(.largeTitle.weight(.bold))
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    Button {
                        showingAbout = true
                    } label: {
                        Label("About JPEG XL", systemImage: "info.circle")
                            .labelStyle(.iconOnly)
                            .font(.title3)
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .hoverEffect(.highlight)
                    .accessibilityLabel("About JPEG XL")
                    .accessibilityHint("Shows information about JPEG XL and open-source licenses.")
                    .accessibilityIdentifier("jxl-convert-about")

                    Button {
                        dismiss()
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
                    .keyboardShortcut(.cancelAction)
                    .accessibilityLabel("Close")
                    .accessibilityHint("Cancels converting these selected photos.")
                    .accessibilityIdentifier("jxl-convert-close")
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
                .fixedSize(horizontal: false, vertical: true)
                .sensoryFeedback(.selection, trigger: convertVM.mode)

                advancedSection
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
                onConvert()
            } label: {
                Text("Convert")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .frame(maxWidth: 560)
            .accessibilityHint("Starts converting the selected photos to JPEG XL.")
            .accessibilityIdentifier("jxl-convert")
        }
        .presentationDetents(
            wide || dynamicTypeSize.isAccessibilitySize ? [.large] : [.fraction(0.72), .large],
            selection: $detent
        )
        .presentationSizing(.form)
        .presentationBackground(Color(.systemBackground))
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
                    if dynamicTypeSize.isAccessibilitySize, !showingAdvanced, let summary = convertVM.advancedSummary {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Advanced")
                                .font(.headline)
                                .foregroundStyle(.primary)
                            Text(summary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        Spacer(minLength: 8)
                    } else {
                        Text("Advanced")
                            .font(.headline)
                            .foregroundStyle(.primary)
                            .layoutPriority(1)
                        Spacer(minLength: 8)
                        if !showingAdvanced, let summary = convertVM.advancedSummary {
                            Text(summary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(showingAdvanced ? 90 : 0))
                }
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44)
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

struct JXLSettingsSheet: View {
    var convertVM: JXLConvertViewModel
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
                    .fixedSize(horizontal: false, vertical: true)
                    .sensoryFeedback(.selection, trigger: convertVM.mode)

                    JXLConverterSettingsCard(convertVM: convertVM)
                }
                .frame(maxWidth: 560, alignment: .leading)
                .padding(.horizontal, JXLActionBarMetrics.horizontalInset)
                .padding(.top, 16)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .scrollBounceBehavior(.basedOnSize)
            .background(Color(.systemBackground))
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
        .presentationDetents([.large])
        .presentationSizing(.form)
        .presentationBackground(Color(.systemBackground))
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
    var convertVM: JXLConvertViewModel
    var identifierPrefix: String = "jxl"
    var usesGroupedSurface: Bool = false
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var showingEffort10Alert = false
    @State private var draftEffort: Double
    @State private var isDraggingEffort = false
    @State private var draftSizeLimit: String
    @FocusState private var isSizeLimitFieldFocused: Bool

    init(
        convertVM: JXLConvertViewModel,
        identifierPrefix: String = "jxl",
        usesGroupedSurface: Bool = false
    ) {
        self.convertVM = convertVM
        self.identifierPrefix = identifierPrefix
        self.usesGroupedSurface = usesGroupedSurface
        _draftEffort = State(initialValue: Double(convertVM.effort))
        _draftSizeLimit = State(initialValue: convertVM.sizeLimitLabel)
    }

    private var displayedEffort: Int {
        isDraggingEffort ? Int(draftEffort.rounded()) : convertVM.effort
    }

    private var isExactMode: Bool {
        convertVM.mode == .exact
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            JXLQualityPicker(convertVM: convertVM, identifierPrefix: identifierPrefix)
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
        .background(Color(usesGroupedSurface ? .secondarySystemGroupedBackground : .secondarySystemBackground), in: .rect(cornerRadius: 22))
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
        .onChange(of: convertVM.sizeLimitBytes) { _, _ in
            if !isSizeLimitFieldFocused {
                draftSizeLimit = convertVM.sizeLimitLabel
            }
        }
        .onChange(of: convertVM.sizeLimitEnabled) { _, enabled in
            if enabled && !isSizeLimitFieldFocused {
                draftSizeLimit = convertVM.sizeLimitLabel
            }
        }
        .onChange(of: isSizeLimitFieldFocused) { _, focused in
            if !focused {
                commitDraftSizeLimit()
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
                    .accessibilityHidden(true)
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
                .accessibilityIdentifier("\(identifierPrefix)-effort-slider")
                Text("Small")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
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
            .accessibilityHint(isExactMode
                ? "Unavailable in Exact lossless mode. Switch to Smaller to cap file size."
                : "Caps each converted file at a target file size.")
            .accessibilityIdentifier("\(identifierPrefix)-size-limit-toggle")

            if convertVM.sizeLimitEnabled && !isExactMode {
                Picker(
                    "Size limit",
                    selection: Binding<JXLSizeLimitChoice?>(
                        get: { JXLSizeLimitChoice(rawValue: convertVM.sizeLimitBytes) },
                        set: { chosen in
                            guard let chosen else { return }
                            isSizeLimitFieldFocused = false
                            convertVM.setSizeLimitChoice(chosen)
                            draftSizeLimit = chosen.label
                        }
                    )
                ) {
                    if dynamicTypeSize.isAccessibilitySize && JXLSizeLimitChoice(rawValue: convertVM.sizeLimitBytes) == nil {
                        Text(convertVM.sizeLimitLabel).tag(JXLSizeLimitChoice?.none)
                    }
                    ForEach(JXLSizeLimitChoice.allCases) { choice in
                        Text(choice.label).tag(Optional(choice))
                    }
                }
                .modifier(JXLAdaptiveSegmentedPickerStyle())
                .labelsHidden()
                .accessibilityLabel("Size limit")
                .accessibilityHint("Selects the maximum file size target.")
                .accessibilityIdentifier("\(identifierPrefix)-size-limit-picker")

                TextField("No limit", text: $draftSizeLimit)
                    .textFieldStyle(.roundedBorder)
                    .keyboardType(.numbersAndPunctuation)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($isSizeLimitFieldFocused)
                    .onChange(of: draftSizeLimit) { _, updated in
                        guard isSizeLimitFieldFocused else { return }
                        if let parsed = JXLByteLimitParser.parse(updated), parsed > 0 {
                            convertVM.setSizeLimitBytes(parsed)
                        }
                    }
                    .onSubmit {
                        commitDraftSizeLimit()
                    }
                    .frame(minHeight: 44)
                    .accessibilityLabel("Size limit")
                    .accessibilityIdentifier("\(identifierPrefix)-size-limit-field")
            }
        }
        .disabled(isExactMode)
        .opacity(isExactMode ? 0.48 : 1.0)
    }

    private var longerSideControl: some View {
        VStack(alignment: .leading, spacing: 8) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Longer side")
                    Spacer()
                    Text(isExactMode || convertVM.longerSide == .original ? "Original" : "\(convertVM.longerSide.rawValue) px")
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Longer side")
                    Text(isExactMode || convertVM.longerSide == .original ? "Original" : "\(convertVM.longerSide.rawValue) px")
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
            .accessibilityHint(isExactMode
                ? "Unavailable in Exact lossless mode. Exact keeps original pixel dimensions."
                : "Chooses original dimensions or downscales the longer edge.")
            .accessibilityIdentifier("\(identifierPrefix)-longer-side-picker")
        }
        .disabled(isExactMode)
        .opacity(isExactMode ? 0.48 : 1.0)
    }

    private var jpegXLAlbumControl: some View {
        Toggle(
            "JPEG XL album",
            isOn: Binding(
                get: { convertVM.fileIntoJPEGXLAlbum },
                set: { on in Task { await convertVM.setFileIntoJPEGXLAlbum(on) } }
            )
        )
        .accessibilityHint("Adds every JPEG XL you save to Photos to a JPEG XL album.")
        .accessibilityIdentifier("\(identifierPrefix)-album-toggle")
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
        .accessibilityIdentifier("\(identifierPrefix)-remove-location-toggle")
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
        .accessibilityIdentifier("\(identifierPrefix)-progressive-toggle")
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
            .accessibilityIdentifier("\(identifierPrefix)-auto-convert-toggle")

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
                .accessibilityIdentifier("\(identifierPrefix)-auto-camera-toggle")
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
        .accessibilityIdentifier("\(identifierPrefix)-auto-delete-originals-toggle")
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
        .accessibilityIdentifier("\(identifierPrefix)-keep-awake-toggle")
    }

    private func commitDraftSizeLimit() {
        let trimmed = draftSizeLimit.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            convertVM.setSizeLimitEnabled(false)
            draftSizeLimit = convertVM.sizeLimitLabel
            return
        }
        if convertVM.applyTypedSizeLimit(trimmed) {
            draftSizeLimit = convertVM.sizeLimitLabel
        } else {
            draftSizeLimit = convertVM.sizeLimitLabel
        }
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

struct JXLQualityPicker: View {
    var convertVM: JXLConvertViewModel
    var identifierPrefix: String = "jxl"

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Quality")
            Picker(
                "Quality",
                selection: Binding(
                    get: { convertVM.qualityChoice },
                    set: { convertVM.setQualityChoice($0) }
                )
            ) {
                ForEach(JXLQualityChoice.allCases) { choice in
                    Text(choice.label).tag(choice)
                }
            }
            .modifier(JXLAdaptiveSegmentedPickerStyle())
            .labelsHidden()
            .accessibilityLabel("Quality")
            .accessibilityValue(convertVM.qualityChoice.label)
            .accessibilityHint("Selects High, Very high, or Lossless quality.")
            .accessibilityIdentifier("\(identifierPrefix)-quality-picker")
        }
    }
}

struct JXLModeTile: View {
    let mode: JXLConvertMode
    let selected: Bool
    var tilePadding: CGFloat = 16
    var minHeight: CGFloat = 156
    var identifierPrefix: String = "jxl-mode"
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
        .padding(tilePadding)
        .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
        .contentShape(.rect(cornerRadius: 24))
        .glassEffect(
            JXLReduceMotion.interactiveGlass(
                selected ? .regular.tint(Color.accentColor.opacity(0.22)) : .regular,
                reduceMotion: reduceMotion
            ),
            in: .rect(cornerRadius: 24)
        )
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
        .accessibilityIdentifier("\(identifierPrefix)-\(mode.rawValue)")
    }
}
