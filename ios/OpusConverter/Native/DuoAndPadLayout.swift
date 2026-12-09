import SwiftUI
import UIKit

enum OpusNarrowRoute: Hashable, Sendable {
    case trim
    case details
}

/// The app's one screen. Narrow (iPhone): sculpted content hero with live waveform, output controls,
/// and a floating Liquid Glass action bar. Wide (iPad): centered stage with inline waveform Trim studio
/// and a collapsible Output & Details inspector.
struct OpusRootContainerView: View {
    @Bindable var store: ControlStore
    let appVersion: String
    let mplNoticeText: String
    let thirdPartyNoticesText: String

    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsInspector = true
    @State private var narrowPath: [OpusNarrowRoute] = []

    private var isWide: Bool { sizeClass == .regular }

    var body: some View {
        NavigationStack(path: $narrowPath) {
            Group {
                if !store.hasLoadedMedia {
                    OpusEmptyState(store: store, isWide: isWide)
                } else if store.isConverting {
                    OpusConvertingStage(store: store, isWide: isWide)
                } else if isWide {
                    OpusWideStage(store: store, showsKeyboardToolbar: !showsInspector)
                } else {
                    OpusNarrowList(store: store)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(uiColor: .systemGroupedBackground))
            .overlay {
                if store.isDropTargeted {
                    OpusDropOverlay()
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .scale(scale: 0.97)))
                }
            }
            .animation(reduceMotion ? nil : .snappy, value: store.state.phase)
            .animation(reduceMotion ? nil : .snappy, value: store.state.busy)
            .animation(reduceMotion ? nil : .snappy, value: store.isDropTargeted)
            .navigationTitle("Opus Converter")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: OpusNarrowRoute.self) { route in
                switch route {
                case .trim:
                    OpusTrimPage(store: store)
                case .details:
                    OpusDetailsPage(store: store)
                }
            }
            .toolbar { toolbar }
            .sheet(item: $store.activeSheet) { sheet in
                switch sheet {
                case .about:
                    AboutLicensesSheet(appVersion: appVersion, mplNoticeText: mplNoticeText,
                                       thirdPartyNoticesText: thirdPartyNoticesText)
                        .preferredColorScheme(.dark)
                case .outputSettings:
                    OpusOutputSettingsSheet(store: store)
                        .preferredColorScheme(.dark)
                }
            }
            .sensoryFeedback(trigger: store.hasCompletedOutput) { _, done in done ? .success : nil }
            .sensoryFeedback(trigger: store.exportSuccessCounter) { _, _ in .success }
            .sensoryFeedback(trigger: store.effectiveStatusIsError) { _, failed in failed ? .error : nil }
            .onChange(of: isWide) { _, wide in
                if wide && !narrowPath.isEmpty {
                    narrowPath.removeAll()
                }
            }
            .onChange(of: store.hasLoadedMedia) { _, loaded in
                if !loaded && !narrowPath.isEmpty {
                    narrowPath.removeAll()
                }
            }
            .onChange(of: store.isConverting) { _, converting in
                if converting && !narrowPath.isEmpty {
                    narrowPath.removeAll()
                }
            }
            .onChange(of: scenePhase) { _, nextPhase in
                if nextPhase != .active && !store.isConverting {
                    store.trigger("trim.play", value: .bool(false))
                }
            }
        }
        .tint(OpusTheme.accent)
        // On the stack, not inside it: the inspector is its own trailing column and the navigation bar, with its
        // buttons, ends where the inspector begins.
        .inspector(isPresented: Binding(get: { isWide && store.hasLoadedMedia && !store.isConverting && showsInspector },
                                        set: { showsInspector = $0 })) {
            OpusInspector(store: store)
                .tint(OpusTheme.accent)
                .preferredColorScheme(.dark)
                .inspectorColumnWidth(min: 300, ideal: 344, max: 420)
        }
        .preferredColorScheme(.dark)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if isWide && store.hasLoadedMedia && !store.isConverting {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    withAnimation(reduceMotion ? nil : .snappy) { showsInspector.toggle() }
                } label: {
                    Label("Output Settings", systemImage: "sidebar.trailing")
                }
                .accessibilityHint(showsInspector ? "Hides the output and details inspector." : "Shows the output and details inspector.")
                .accessibilityIdentifier("opus.inspectorToggle")
            }
        }
        ToolbarItem(placement: .primaryAction) {
            Menu {
                if let open = store.control("input.open") {
                    Button { store.trigger(open.id) } label: { Label("Open File", systemImage: "folder") }
                        .disabled(!open.isEnabled)
                        .accessibilityHint("Chooses an audio or video file from Files.")
                }
                if let photos = store.control("input.photos") {
                    Button { store.trigger(photos.id) } label: { Label("Open Video from Photos", systemImage: "photo.on.rectangle") }
                        .disabled(!photos.isEnabled)
                        .accessibilityHint("Chooses a video from Photos to extract its audio.")
                }
                if let reset = store.control("input.reset"), reset.isEnabled {
                    if store.state.hasQueuedFile == true {
                        Button { store.trigger(reset.id) } label: { Label("Open Shared File", systemImage: "square.and.arrow.down.on.square") }
                            .accessibilityHint("Opens the next shared file waiting to convert.")
                            .accessibilityIdentifier("opus.openQueuedFile")
                    }
                    Button(role: .destructive) { store.trigger(reset.id) } label: { Label("Close File", systemImage: "xmark.circle") }
                        .accessibilityHint("Closes the current file and returns to the start screen.")
                }
                if !store.hasLoadedMedia {
                    Divider()
                    Button { store.activeSheet = .outputSettings } label: {
                        Label("Output Settings", systemImage: "slider.horizontal.3")
                    }
                    .disabled(store.isConverting)
                    .accessibilityHint("Adjusts default output format, quality, and channels.")
                    .accessibilityIdentifier("opus.emptyOutputSettings")
                }
                Divider()
                Button { store.activeSheet = .about } label: { Label("About and Licenses", systemImage: "info.circle") }
                    .accessibilityHint("Shows version details, open-source licenses, and feedback.")
            } label: {
                Label("More", systemImage: "ellipsis")
            }
            .accessibilityHint("Opens file, output, and app options.")
            .accessibilityIdentifier("opus.overflowMenu")
        }
    }
}

// MARK: - Drag and Drop Overlay

private struct OpusDropOverlay: View {
    var body: some View {
        ZStack {
            Color(uiColor: .systemGroupedBackground)
                .opacity(0.72)
                .ignoresSafeArea()
            VStack(spacing: 14) {
                OpusAcousticTile(side: 64, isPlaying: true)
                Text("Drop to Open Audio")
                    .font(.title3.weight(.semibold))
                Text("Audio and video files are supported.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 36)
            .padding(.vertical, 32)
            .glassEffect(.regular.tint(OpusTheme.accent.opacity(0.12)), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

// MARK: - Empty

/// No file yet: sculpted acoustic centerpiece, the two ways to open media, and a quick preset pill.
struct OpusEmptyState: View {
    let store: ControlStore
    var isWide: Bool = false

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var failure: String? {
        guard store.effectiveStatusIsError, let text = store.effectiveStatusText, !text.isEmpty else { return nil }
        return text
    }

    private var startupNotice: String? {
        guard !store.effectiveStatusIsError, let text = store.effectiveStatusText, !text.isEmpty else { return nil }
        return text
    }

    private var activePresetSummary: String? {
        guard store.registry != nil, let formatLabel = store.activeFormatLabel else { return nil }
        let bitrateText: String? = {
            guard let desc = store.control("bitrate") else { return nil }
            let val = store.stringValue(for: desc.id)
            return store.options(for: desc).first(where: { $0.id == val })?.label
        }()
        let channelsText: String? = {
            guard let desc = store.control("channels") else { return nil }
            let val = store.stringValue(for: desc.id)
            return store.options(for: desc).first(where: { $0.id == val })?.label
        }()
        let parts = [formatLabel, bitrateText, channelsText].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// Before the page has described its controls both buttons are drawn, enabled, so the screen never changes shape
    /// and never shows grey buttons at launch. A tap before then waits and runs once the page is ready.
    private func shows(_ id: String) -> Bool { store.registry == nil || store.control(id) != nil }
    private func allows(_ id: String) -> Bool { store.registry == nil || (store.control(id)?.isEnabled ?? false) }

    var body: some View {
        ZStack {
            // Subtle radial atmosphere behind the glass app-icon emblem (dark mode glow)
            RadialGradient(
                colors: [
                    OpusTheme.accent.opacity(colorScheme == .dark ? 0.16 : 0.07),
                    Color.clear,
                ],
                center: UnitPoint(x: 0.5, y: 0.35),
                startRadius: 12,
                endRadius: isWide ? 390 : 270
            )
            .ignoresSafeArea()
            .allowsHitTesting(false)

            emptyStateContent
        }
        .animation(reduceMotion ? nil : .snappy, value: failure)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.emptyState")
    }

    @ViewBuilder
    private var emptyStateContent: some View {
        if typeSize.isAccessibilitySize {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    emptyCenterStack
                    presetPillBar
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 16)
            }
        } else if verticalSizeClass == .compact {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    compactCenterStack
                    presetPillBar
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 12)
            }
        } else {
            ViewThatFits(in: .vertical) {
                VStack(spacing: 0) {
                    Spacer(minLength: 0)
                    emptyCenterStack
                    Spacer(minLength: 0)
                    presetPillBar
                }
                .frame(maxWidth: .infinity)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 0) {
                        emptyCenterStack
                        presetPillBar
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)
                }
            }
        }
    }

    private var presetPillBar: some View {
        ZStack {
            if failure == nil, let preset = activePresetSummary {
                Button {
                    store.activeSheet = .outputSettings
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "slider.horizontal.3")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(OpusTheme.accent)
                            .accessibilityHidden(true)
                        Text(preset)
                            .font(.footnote.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.horizontal, 4)
                }
                .buttonStyle(.glass)
                .controlSize(.small)
                .disabled(store.isConverting)
                .accessibilityLabel("Output Settings, \(preset)")
                .accessibilityHint("Adjusts output format, quality, and channels before choosing a file.")
                .accessibilityIdentifier("opus.emptyPresetPill")
                .transition(.opacity)
            }
        }
        .frame(minHeight: 34)
        .padding(.horizontal, 28)
        .padding(.bottom, 16)
        .animation(reduceMotion ? nil : .snappy, value: activePresetSummary)
    }

    private var emptyCenterStack: some View {
        VStack(spacing: 30) {
            heroBlock(logoSide: isWide ? 176 : 156)
            openButtons
        }
        .padding(.horizontal, 28)
        .padding(.bottom, 20)
    }

    /// An iPhone in landscape is about 390 points tall, too short for the hero above both buttons: Video from Photos fell
    /// below the screen (8 Dec, run 48067345681). The hero and the buttons sit side by side so both buttons always show.
    private var compactCenterStack: some View {
        HStack(spacing: 40) {
            heroBlock(logoSide: 96)
            openButtons
        }
        .padding(.horizontal, 28)
        .padding(.bottom, 12)
    }

    private func heroBlock(logoSide: CGFloat) -> some View {
        let subheadlineStyle: AnyShapeStyle = contrast == .increased ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary)
        return VStack(spacing: 20) {
            if failure != nil {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 36, weight: .semibold))
                    .foregroundStyle(.orange)
                    .frame(width: 84, height: 84)
                    .glassEffect(.regular, in: Circle())
                    .accessibilityHidden(true)
            } else {
                OpusGlassHeroLogo(side: logoSide)
                    .shadow(
                        color: OpusTheme.accent.opacity(colorScheme == .dark ? 0.26 : 0.14),
                        radius: 34,
                        y: 10
                    )
            }

            VStack(spacing: 6) {
                Text(failure == nil ? "Convert Audio" : "Couldn\u{2019}t Open File")
                    .font(isWide ? .title.weight(.semibold) : .title2.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                if let failure {
                    Text(failure)
                        .font(.subheadline)
                        .foregroundStyle(subheadlineStyle)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 360)
                        .accessibilityIdentifier("opus.statusError")
                } else if let startupNotice {
                    Text(startupNotice)
                        .font(.subheadline)
                        .foregroundStyle(subheadlineStyle)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 360)
                        .accessibilityIdentifier("opus.startupNotice")
                } else {
                    Text("Open any audio or video file.")
                        .font(.subheadline)
                        .foregroundStyle(subheadlineStyle)
                        .multilineTextAlignment(.center)
                }
            }
        }
    }

    private var openButtons: some View {
        GlassEffectContainer(spacing: 12) {
            VStack(spacing: 12) {
                if shows("input.open") {
                    Button {
                        store.trigger("input.open")
                    } label: {
                        Label("Choose Audio", systemImage: "folder")
                            .fontWeight(.semibold)
                            .foregroundStyle(.white)
                            .frame(minWidth: 232)
                    }
                    .buttonStyle(.glass(OpusTheme.prominentGlass))
                    .disabled(!allows("input.open"))
                    .accessibilityHint("Opens Files to pick an audio or video file.")
                    .accessibilityIdentifier("control.input.open")
                }
                if shows("input.photos") {
                    Button {
                        store.trigger("input.photos")
                    } label: {
                        Label("Video from Photos", systemImage: "photo.on.rectangle")
                            .fontWeight(.medium)
                            .frame(minWidth: 232)
                    }
                    .buttonStyle(.glass)
                    .disabled(!allows("input.photos"))
                    .accessibilityHint("Opens Photos to pick a video and extract its audio.")
                    .accessibilityIdentifier("control.input.photos")
                }
            }
        }
        .controlSize(.large)
    }
}

// MARK: - Narrow (iPhone)

struct OpusNarrowList: View {
    let store: ControlStore
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var resultScrollTick = 0

    private var completedOutputScrollKey: String {
        guard store.hasCompletedOutput else { return "" }
        return store.state.document.outputToken ?? "done"
    }

    var body: some View {
        ScrollViewReader { proxy in
            List {
                Section {
                    OpusSourceRow(store: store, showsInlinePlay: true, showsWaveform: true)
                    if store.isInspecting {
                        OpusInspectingRow(store: store)
                    } else if store.hasCompletedOutput {
                        OpusResultRow(store: store)
                            .id("opus.resultRowAnchor")
                    }
                } footer: {
                    OpusBackgroundFooter(store: store)
                }
                OpusStatusSection(store: store)
                OpusOutputSection(store: store)
                    .disabled(store.isBusy)
                OpusEditSection(store: store)
            }
            .listStyle(.insetGrouped)
            .contentMargins(.bottom, 24, for: .scrollContent)
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .safeAreaBar(edge: .bottom) {
                OpusConvertBar(store: store)
            }
            .onChange(of: resultScrollTick) { _, _ in
                if store.hasCompletedOutput && typeSize.isAccessibilitySize {
                    proxy.scrollTo("opus.resultRowAnchor", anchor: .top)
                }
            }
        }
        .task(id: completedOutputScrollKey) {
            guard !completedOutputScrollKey.isEmpty, typeSize.isAccessibilitySize else { return }
            resultScrollTick &+= 1
            try? await Task.sleep(nanoseconds: 80_000_000)
            guard !Task.isCancelled, store.hasCompletedOutput, typeSize.isAccessibilitySize else { return }
            resultScrollTick &+= 1
        }
    }
}

// MARK: - Wide (iPad, open Duo)

/// Content-first studio stage on wide screens: adaptive hero header (lush cover art when present,
/// compact horizontal acoustic bar when absent), conversion result, and unified waveform Trim Studio.
struct OpusWideStage: View {
    let store: ControlStore
    var showsKeyboardToolbar: Bool = false
    @Environment(\.dynamicTypeSize) private var typeSize

    private var document: ControlDocumentSummary { store.state.document }

    private var displayTitle: String {
        document.name.isEmpty ? (document.sourceName ?? "") : document.name
    }

    var body: some View {
        Form {
            Section {
                if store.hasArtwork {
                    VStack(spacing: 14) {
                        OpusArtworkTile(store: store, side: 176)
                            .shadow(color: .black.opacity(0.18), radius: 22, y: 10)
                        headerText(centered: true)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 20)
                    .padding(.bottom, 6)
                } else {
                    HStack(spacing: 18) {
                        OpusArtworkTile(store: store, side: 72)
                            .shadow(color: OpusTheme.accent.opacity(0.16), radius: 14, y: 5)
                        headerText(centered: false)
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 12)
                    .padding(.bottom, 4)
                }
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)

            OpusStatusSection(store: store)
            if store.isInspecting {
                Section { OpusInspectingRow(store: store) }
            } else if store.hasCompletedOutput {
                Section { OpusResultRow(store: store) } footer: { OpusBackgroundFooter(store: store) }
            } else if !store.effectiveStatusIsError, store.state.background?.expired == true, !store.backgroundNotice.isEmpty {
                Section { Label(store.backgroundNotice, systemImage: "moon") }
            }
            OpusTrimForm(store: store)
                .disabled(store.isBusy)
        }
        .scrollDismissesKeyboard(.interactively)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .toolbar {
            if showsKeyboardToolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }
                    .accessibilityHint("Dismisses the keyboard.")
                    .accessibilityIdentifier("opus.keyboardDone")
                }
            }
        }
        // Cap the inset-grouped Form width directly rather than overriding horizontal scroll contentMargins,
        // preserving symmetric left and right card corners next to the trailing inspector.
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
        .background(Color(uiColor: .systemGroupedBackground))
        .safeAreaBar(edge: .bottom) {
            OpusConvertBar(store: store, maxButtonWidth: 640)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.wideStage")
    }

    @ViewBuilder
    private func headerText(centered: Bool) -> some View {
        VStack(alignment: centered ? .center : .leading, spacing: 5) {
            Text(displayTitle)
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(centered ? .center : .leading)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("opus.sourceTitle")
            if !wideTagSummary.isEmpty {
                Text(wideTagSummary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(centered ? .center : .leading)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    .accessibilityIdentifier("opus.tagSummary")
            }
            Text(wideDetail)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            if store.isLoadedMediaVideo {
                OpusVideoShrinkerCredit()
            }
            if let trimmed = store.state.trimmedSummary, !trimmed.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "timeline.selection")
                        .font(.caption2.weight(.semibold))
                        .accessibilityHidden(true)
                    Text(trimmed)
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                }
                .foregroundStyle(OpusTheme.accent)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("opus.trimmedRange")
            }
        }
    }

    private var wideTagSummary: String {
        let artist = store.stringValue(for: "meta.artist").trimmingCharacters(in: .whitespacesAndNewlines)
        let album = store.stringValue(for: "meta.album").trimmingCharacters(in: .whitespacesAndNewlines)
        return [artist, album].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var wideDetail: String {
        let codec = (document.codec ?? "").isEmpty ? nil : document.codec?.uppercased()
        return [OpusFormat.duration(document.duration), codec, OpusFormat.sampleRate(document.sampleRate), OpusFormat.fileSize(document.size)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }
}

/// Output settings and details beside the file on wide screens.
struct OpusInspector: View {
    let store: ControlStore

    var body: some View {
        Form {
            OpusOutputSection(store: store)
                .disabled(store.isBusy)
            OpusDetailsForm(store: store)
                .disabled(store.isBusy)
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
                .accessibilityHint("Dismisses the keyboard.")
                .accessibilityIdentifier("opus.keyboardDone")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.inspector")
    }
}
