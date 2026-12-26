import SwiftUI


struct OpusStartScreen: View {
    let store: ControlStore
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 39

    private func allows(_ id: String) -> Bool { store.registry == nil || store.control(id)?.isEnabled == true }

    var body: some View {
        OpusCenteredScreen(sheet: store.activeSheet) {
            VStack(spacing: 8) {
                Text(".opus converter")
                    .font(.system(size: min(titleSize, 64), weight: .semibold))
                    .tracking(-0.6)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("opus.title")
                Text("powered by shrinker.video")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("opus.poweredBy")
            }
        } bottom: {
            VStack(spacing: 16) {
                VStack(spacing: 12) {
                    Button { store.trigger("input.open") } label: {
                        if store.isPreparingImport {
                            ProgressView().accessibilityLabel("Preparing file").frame(minWidth: 232)
                        } else {
                            OpusButtonTitle("Choose Audio")
                        }
                    }
                    .litGlass()
                    .disabled(store.isPreparingImport || !allows("input.open"))
                    .accessibilityIdentifier("control.input.open")
                    if store.isPreparingImport {
                        Button { store.cancelPreparingImport() } label: { OpusButtonTitle("Cancel") }
                            .clearGlass()
                            .accessibilityIdentifier("opus.cancelExternalOpen")
                    } else {
                        Button { store.trigger("input.photos") } label: { OpusButtonTitle("Video from Photos") }
                            .clearGlass()
                            .disabled(!allows("input.photos"))
                            .accessibilityIdentifier("control.input.photos")
                    }
                }
                OpusStatusLine(store: store)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.emptyState")
    }
}

extension View {
    func litGlass() -> some View {
        fontWeight(.semibold).foregroundStyle(.white).buttonStyle(.glass(OpusTheme.prominentGlass)).controlSize(.large)
    }

    func clearGlass() -> some View {
        fontWeight(.medium).buttonStyle(.glass(.clear)).controlSize(.large)
    }

    func quiet() -> some View {
        fontWeight(.medium).buttonStyle(.plain).foregroundStyle(.secondary)
    }
}

struct OpusButtonTitle: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).lineLimit(2).multilineTextAlignment(.center).frame(minWidth: 232)
    }
}

struct OpusIcon: View {
    let symbol: String
    let label: String
    let id: String
    let action: @MainActor () -> Void

    init(_ symbol: String, _ label: String, id: String, action: @escaping @MainActor () -> Void) {
        self.symbol = symbol
        self.label = label
        self.id = id
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(symbol == "scissors" ? .body.weight(.thin) : .title3.weight(.light)).frame(width: 56, height: 48).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

struct OpusCenteredScreen<Top: View, Bottom: View>: View {
    var sheet: OpusDetailSheet?
    @ViewBuilder let top: Top
    @ViewBuilder let bottom: Bottom
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let isShort = verticalSizeClass == .compact && !typeSize.isAccessibilitySize
        let layout = isShort ? AnyLayout(HStackLayout(spacing: 40)) : AnyLayout(VStackLayout(spacing: 28))
        GeometryReader { screen in
            ScrollView {
                layout {
                    top.frame(maxWidth: 440).opacity(sheet != nil && horizontalSizeClass == .regular ? 0 : 1)
                    bottom.opacity(sheet == nil ? 1 : 0)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 48)
                .frame(maxWidth: .infinity, minHeight: screen.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .animation(OpusTheme.fade, value: sheet)
    }
}

struct OpusFileScreen: View {
    let store: ControlStore

    private var document: ControlDocumentSummary { store.state.document }
    private var isWaiting: Bool { store.isBusy || store.isPreparingImport }

    var body: some View {
        OpusCenteredScreen(sheet: store.activeSheet) {
            VStack(spacing: 0) {
                Text(document.name.isEmpty ? document.sourceName ?? "" : document.name)
                    .font(.largeTitle.weight(.semibold))
                    .tracking(-0.6)
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .minimumScaleFactor(0.5)
                    .truncationMode(.middle)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("opus.sourceTitle")
                if store.isLoadedMediaVideo { OpusVideoShrinkerCredit().padding(.top, 6) }
                let tags = OpusDocumentMetadata.tagSummary(for: store)
                if !tags.isEmpty {
                    Text(tags)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .padding(.top, 8)
                        .accessibilityIdentifier("opus.tagSummary")
                }
                length.padding(.top, 14)
                HStack(spacing: 0) {
                    icon("pencil", "Edit Metadata", id: "opus.detailsLink", .details)
                    icon("scissors", "Trim", id: "opus.trimLink", .trim)
                    icon("slider.horizontal.3", "Settings", id: "opus.settingsLink", .outputSettings)
                }
                .padding(.horizontal, 6)
                .glassEffect(.clear.interactive(), in: .capsule)
                .task { _ = OpusLamp.shared }
                .padding(.top, 18)
                .padding(.bottom, 22)
                VStack(spacing: 8) { facts }.opacity(store.activeSheet == nil ? 1 : 0)
            }
        } bottom: {
            VStack(spacing: 12) {
                Button { store.trigger("convert") } label: { OpusButtonTitle(store.isConvertEnabled ? "Convert" : "Save") }
                    .litGlass()
                    .disabled(isWaiting || store.control("convert")?.isEnabled != true)
                    .accessibilityIdentifier("control.convert")
                Button {
                    if store.isPreparingImport { store.cancelPreparingImport() } else { store.trigger("input.reset") }
                } label: {
                    OpusButtonTitle(store.isPreparingImport ? "Cancel" : store.state.hasQueuedFile == true ? "Open Shared File" : "Choose Another")
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                }
                .quiet()
                .disabled(!store.isPreparingImport && store.control("input.reset")?.isEnabled != true)
                .accessibilityIdentifier("opus.convertAnother")
                OpusStatusLine(store: store)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.fileScreen")
    }

    @ViewBuilder
    private var facts: some View {
        if OpusTrimSummary.isTrimmed(store) {
            Text(OpusTrimSummary.text(store))
                .font(.footnote.monospacedDigit())
                .foregroundStyle(.secondary)
                .accessibilityLabel(OpusFormat.spokenRangeText(OpusTrimSummary.text(store)))
                .accessibilityIdentifier("opus.trimmedRange")
        }
        if let facts = store.state.configSummary, !facts.isEmpty, !store.isInspecting {
            Text(OpusFormat.keepingPartsWhole(facts))
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("opus.sourceDetail")
        }
    }

    @ViewBuilder
    private var length: some View {
        if store.isInspecting || store.isPreparingImport {
            ProgressView().accessibilityLabel(store.isInspecting ? "Reading file" : "Preparing file")
                .accessibilityIdentifier("opus.inspectingRow")
        } else if let duration = OpusFormat.duration(document.duration) {
            Text(duration)
                .font(.title2.weight(.light).monospacedDigit())
                .accessibilityIdentifier("opus.duration")
        }
    }

    private func icon(_ symbol: String, _ label: String, id: String, _ sheet: OpusDetailSheet) -> some View {
        OpusIcon(symbol, label, id: id) { store.activeSheet = sheet }
            .disabled(isWaiting)
    }
}

struct OpusStatusLine: View {
    let store: ControlStore

    var body: some View {
        let banner = OpusPhaseRules.statusBanner(
            statusText: store.effectiveStatusText, isError: store.effectiveStatusIsError, isInspecting: store.isInspecting,
            hasCompletedOutput: store.hasCompletedOutput, saveStatus: store.state.saveStatus)
        switch banner {
        case .error(let text): line(text, "opus.statusError")
        case .notice(let text): line(text, "opus.statusNotice")
        case nil:
            if OpusPhaseRules.showsBackgroundFooter(
                isError: false, hasCompletedOutput: store.hasCompletedOutput,
                backgroundExpired: store.state.background?.expired, backgroundNotice: store.backgroundNotice) {
                line(store.backgroundNotice, "opus.backgroundNotice")
            }
        }
    }

    private func line(_ text: String, _ id: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 360)
            .accessibilityIdentifier(id)
    }
}

struct OpusDoneScreen: View {
    let store: ControlStore

    private var folder: String? { store.automaticSavedFolderName.flatMap { $0.isEmpty ? nil : $0 } }
    private var folderError: String? { store.automaticSaveErrorText.flatMap { $0.isEmpty ? nil : $0 } }

    var body: some View {
        OpusCenteredScreen {
            VStack(spacing: 10) {
                Text(folder == nil ? "Done." : "Saved.")
                    .font(.system(size: 64, weight: .semibold))
                    .tracking(-2.4)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .accessibilityLabel(folder == nil ? "Done" : "Saved")
                    .accessibilityAddTraits(.isHeader)
                Text(store.state.document.outputName ?? "")
                    .font(.title3.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .minimumScaleFactor(0.7)
                    .truncationMode(.middle)
                    .accessibilityIdentifier("opus.outputName")
                ForEach(notes, id: \.self) { note in
                    Text(OpusFormat.keepingPartsWhole(note))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("opus.resultRow")
        } bottom: {
            VStack(spacing: 12) {
                VStack(spacing: 12) {
                    Button { store.trigger("share") } label: { OpusButtonTitle("Share") }
                        .litGlass()
                        .background { OpusShareAnchorProbe(store: store) }
                        .disabled(store.control("share")?.isEnabled != true)
                        .accessibilityIdentifier("control.share")
                    if folderError != nil {
                        Button { store.retryOutputFolderSave() } label: { OpusButtonTitle("Change Folder") }
                            .clearGlass()
                            .accessibilityIdentifier("opus.doneChangeFolder")
                    } else {
                        Button { store.trigger("save") } label: { OpusButtonTitle("Save") }
                            .clearGlass()
                            .disabled(store.control("save")?.isEnabled != true)
                            .accessibilityLabel("Save to Files")
                            .accessibilityIdentifier("control.save")
                    }
                }
                Button { store.trigger("input.reset") } label: {
                    OpusButtonTitle(store.state.hasQueuedFile == true ? "Open Shared File" : "Convert Another")
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                }
                .quiet()
                .disabled(store.control("input.reset")?.isEnabled != true)
                .accessibilityIdentifier("opus.convertAnother")
                OpusStatusLine(store: store)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.doneScreen")
    }

    private var notes: [String] {
        [store.state.outputSummary, folder.map { "In \($0)" } ?? folderError ?? store.state.saveStatus]
            .compactMap { $0 }.filter { !$0.isEmpty }
    }
}

struct OpusConvertingScreen: View {
    let store: ControlStore

    static func numberSize(digits: Int, in screen: CGSize) -> CGFloat {
        let width = max(200, screen.width - 48), height = max(160, screen.height)
        return min(width / (CGFloat(max(2, digits)) * 0.62 + 0.36), width * 0.68, height * 0.5, 420)
    }

    var body: some View {
        let percent = OpusPhaseRules.clampedProgress(store.state.progress).percent
        VStack(spacing: 0) {
            GeometryReader { screen in
                OpusGlassNumber(percent: percent, size: Self.numberSize(digits: String(percent).count, in: screen.size))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement()
                    .accessibilityLabel(store.isConvertEnabled ? "Conversion progress" : "Save progress")
                    .accessibilityValue("\(percent) percent")
                    .accessibilityIdentifier("opus.progressPercent")
            }
            Button { store.trigger("cancel") } label: { OpusButtonTitle(store.isCancelingConversion ? "Canceling…" : "Cancel") }
                .clearGlass()
                .disabled(store.isCancelingConversion || store.control("cancel")?.isEnabled != true)
                .accessibilityIdentifier("control.cancel")
                .padding(.bottom, 20)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.progressRow")
    }
}
