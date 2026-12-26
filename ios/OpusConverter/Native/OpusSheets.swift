import SwiftUI
import UIKit


struct OpusSheet<Content: View>: View {
    let title: String
    let id: String
    var isTall = false
    var isSecond = false
    var cancel: (@MainActor () -> Void)? = nil
    @ViewBuilder let content: Content

    static var margin: CGFloat { 24 }
    @State private var headHeight: CGFloat = 64
    @State private var contentHeight: CGFloat = 354
    @State private var width = Self.window?.bounds.width ?? 390
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var isInTheMiddle = Self.window?.traitCollection.horizontalSizeClass == .regular

    private static var window: UIWindow? {
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }

    private var footRoom: CGFloat { isInTheMiddle ? 31 : max(0, 31 - (Self.window?.safeAreaInsets.bottom ?? 0)) }

    private var trueSize: CGFloat { isTall || isInTheMiddle || verticalSizeClass == .compact ? 1 : width / max(1, width - 16) }

    var body: some View {
        NavigationStack {
            ScrollView {
                OpusTrueSize(scale: trueSize) {
                    content
                        .frame(maxWidth: .infinity)
                        .padding(.bottom, footRoom)
                        .scaleEffect(trueSize)
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { if $0 > 0 { headHeight = $0 } }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .containerBackground(.clear, for: .navigation)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let cancel {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", systemImage: "xmark", role: .cancel) {
                            cancel()
                            dismiss()
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(OpusRoundStyle(size: 46 * trueSize))
                        .accessibilityIdentifier("\(id)Cancel")
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark", role: .confirm) { dismiss() }
                        .labelStyle(.iconOnly)
                        .buttonStyle(OpusRoundStyle(size: 46 * trueSize, isDone: true))
                        .accessibilityIdentifier("\(id)Done")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .tint(.primary)
        .presentationDetents(isTall ? [.large] : [.height(headHeight + contentHeight)])
        .presentationSizing(OpusSheetSizing(height: isTall ? 760 : headHeight + contentHeight))
        .presentationDragIndicator(.hidden)
        .modifier(OpusSheetGround(isSolid: isInTheMiddle && (isTall || isSecond)))
        .preferredColorScheme(.dark)
        .accessibilityAction(.escape) { dismiss() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)Sheet")
    }
}

private struct OpusSheetGround: ViewModifier {
    let isSolid: Bool
    func body(content: Content) -> some View {
        if isSolid { content.presentationBackground(Color(uiColor: .systemBackground)) } else { content }
    }
}

private struct OpusTrueSize: Layout {
    let scale: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width.map { $0 / scale }, height: proposal.height.map { $0 / scale }))
        return CGSize(width: size.width * scale, height: size.height * scale)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center,
                          proposal: ProposedViewSize(width: bounds.width / scale, height: bounds.height / scale))
    }
}

private struct OpusSheetSizing: PresentationSizing {
    let height: CGFloat
    func proposedSize(for root: PresentationSizingRoot, context: PresentationSizingContext) -> ProposedViewSize {
        ProposedViewSize(width: 420, height: height)
    }
}

struct OpusSheetRow: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.title3.weight(.light))
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .contentShape(.rect)
    }
}


struct OpusSettingsSheet: View {
    let store: ControlStore
    let about: OpusAboutSheet
    @State private var showsAdvanced = false
    @State private var showsAbout = false

    var body: some View {
        OpusSheet(title: "Settings", id: "opus.settings") {
            VStack(spacing: 0) {
                choice("format", "Format")
                choice("input.track", "Audio Track")
                choice("bitrate", "Quality")
                if let channels = store.control("channels") {
                    Picker("Channels", selection: Binding(
                        get: { store.stringValue(for: channels.id) },
                        set: { store.trigger(channels.id, value: .string($0)) }
                    )) {
                        ForEach(store.options(for: channels)) { Text($0.label).tag($0.id) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .disabled(!channels.isEnabled)
                    .padding(.vertical, 10)
                    .accessibilityIdentifier("control.channels")
                }
                if let note = OpusFormat.outputNote(
                    fixed: store.state.fixedSummary, config: store.state.configSummary,
                    formatNote: store.state.formatStatus, isConvertEnabled: store.isConvertEnabled) {
                    Text(OpusFormat.keepingPartsWhole(note))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.vertical, 6)
                        .accessibilityIdentifier("opus.settingsNote")
                }
                if store.hasLoadedMedia { toggle("output.convert", "Convert") }
                advanced
                Button { showsAbout = true } label: { Text("About").modifier(OpusSheetRow()) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("opus.about")
            }
            .padding(.horizontal, OpusSheet<EmptyView>.margin)
            .disabled(store.isBusy || store.isPreparingImport)
        }
        .sheet(isPresented: $showsAbout) { about }
    }

    private var advanced: some View {
        DisclosureGroup(isExpanded: $showsAdvanced) {
            VStack(spacing: 0) {
                toggle("location.keep", "Keep Location")
                if let folder = store.outputFolderName {
                    Menu {
                        Button("Change") { store.chooseOutputFolder() }
                            .accessibilityIdentifier("opus.outputFolderChange")
                        Button("Remove", role: .destructive) { store.clearOutputFolder() }
                            .accessibilityIdentifier("opus.outputFolderClear")
                    } label: {
                        value("Output Folder", folder)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("opus.outputFolderMenu")
                } else {
                    Button { store.chooseOutputFolder() } label: { value("Output Folder", "Choose") }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("opus.outputFolderChoose")
                }
                Button { store.openBackgroundSettings() } label: {
                    value("Background Conversion", store.backgroundSettingLabel)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("opus.backgroundSettingsOpen")
            }
        } label: {
            Text("Advanced").modifier(OpusSheetRow())
        }
        .foregroundStyle(.primary)
    }

    @ViewBuilder
    private func choice(_ id: String, _ name: String) -> some View {
        if let control = store.control(id), store.options(for: control).count > 1 {
            let options = store.options(for: control), selected = store.stringValue(for: id)
            let label = options.first { $0.id == selected }?.label ?? selected
            let speech = options.filter(\.isSpeechCompression)
            Menu {
                if speech.isEmpty {
                    items(options, of: id, selected: selected)
                } else {
                    Section("Speech Compression") { items(speech, of: id, selected: selected) }
                    Section("Bitrate") { items(options.filter { !$0.isSpeechCompression }, of: id, selected: selected) }
                }
            } label: {
                HStack {
                    Text(label).lineLimit(1).minimumScaleFactor(0.7)
                    Spacer(minLength: 12)
                    Image(systemName: "chevron.down").font(.footnote).foregroundStyle(.secondary)
                }
                .font(.title2.weight(.light))
                .monospacedDigit()
                .frame(minHeight: 52)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!control.isEnabled)
            .opacity(control.isEnabled ? 1 : 0.35)
            .accessibilityLabel(name)
            .accessibilityValue(label)
            .accessibilityIdentifier("control.\(id)")
        }
    }

    private func items(_ options: [ControlOption], of id: String, selected: String) -> some View {
        ForEach(options) { option in
            Toggle(option.label, isOn: Binding(get: { option.id == selected }, set: { _ in store.trigger(id, value: .string(option.id)) }))
                .disabled(!option.isEnabled)
                .accessibilityIdentifier("option.\(id).\(option.id)")
        }
    }

    @ViewBuilder
    private func toggle(_ id: String, _ name: String) -> some View {
        if let control = store.control(id) {
            Toggle(name, isOn: Binding(get: { store.boolValue(for: id) }, set: { store.trigger(id, value: .bool($0)) }))
                .tint(OpusTheme.accent)
                .disabled(!control.isEnabled)
                .modifier(OpusSheetRow())
                .accessibilityIdentifier("control.\(id)")
        }
    }

    private func value(_ name: String, _ text: String) -> some View {
        HStack {
            Text(name)
            Spacer(minLength: 12)
            Text(text).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
        }
        .modifier(OpusSheetRow())
        .accessibilityElement(children: .combine)
    }
}


struct OpusMetadataSheet: View {
    let store: ControlStore
    @State private var confirmsReset = false

    var body: some View {
        OpusSheet(title: "Metadata", id: "opus.details", isTall: true) {
            VStack(alignment: .leading, spacing: 22) {
                HStack(alignment: .center) {
                    artwork
                    Spacer()
                    if let reset = store.control("metadata.reset") {
                        Button { confirmsReset = true } label: {
                            Text("Reset").frame(minWidth: 64, minHeight: 44, alignment: .trailing).contentShape(.rect)
                        }
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                            .disabled(!reset.isEnabled || !store.hasEditableDetails)
                            .confirmationDialog("Clear every detail?", isPresented: $confirmsReset, titleVisibility: .visible) {
                                Button("Reset", role: .destructive) { store.trigger(reset.id) }
                                    .accessibilityIdentifier("opus.confirmReset")
                            }
                            .accessibilityIdentifier("control.\(reset.id)")
                    }
                }
                if let problem = store.effectiveArtworkStatus, !problem.isEmpty {
                    Text(problem).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("opus.artworkStatus")
                }
                ForEach(rows, id: \.first?.id) { row in
                    HStack(alignment: .top, spacing: 24) {
                        ForEach(row) { OpusTagField(descriptor: $0, store: store) }
                    }
                }
            }
            .padding(.horizontal, OpusSheet<EmptyView>.margin)
            .padding(.top, 8)
            .padding(.bottom, 40)
            .disabled(store.isBusy || store.isPreparingImport)
        }
    }

    private var rows: [[ControlDescriptor]] {
        store.controls(inGroup: "metadata").filter { $0.kind == .text }.reduce(into: []) { rows, field in
            if field.inputKind == "integer", let last = rows.last, last.count == 1, last[0].inputKind == "integer" {
                rows[rows.count - 1].append(field)
            } else {
                rows.append([field])
            }
        }
    }

    @ViewBuilder
    private var artwork: some View {
        if let pick = store.control("artwork.pick") {
            Menu {
                Button("Photos", systemImage: "photo.on.rectangle") { store.pickArtworkFromPhotos?() }
                Button("Files", systemImage: "folder") { store.trigger(pick.id) }
                if let clear = store.control("artwork.clear"), clear.isEnabled {
                    Button("Remove", systemImage: "trash", role: .destructive) { store.trigger(clear.id) }
                        .accessibilityIdentifier("control.\(clear.id)")
                }
            } label: {
                OpusArtwork(store: store, side: 96)
            }
            .buttonStyle(.plain)
            .disabled(!pick.isEnabled)
            .accessibilityLabel(store.hasArtwork ? "Artwork" : "Add Artwork")
            .accessibilityIdentifier("control.\(pick.id)")
        }
    }
}

struct OpusArtwork: View {
    let store: ControlStore
    let side: CGFloat
    @Environment(\.displayScale) private var displayScale
    @State private var image: UIImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                shape.strokeBorder(.tertiary)
                Image(systemName: "photo").font(.title3.weight(.light)).foregroundStyle(.secondary)
            }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .contentShape(shape)
        .task(id: store.state.artworkDataUrl) {
            let source = store.state.artworkDataUrl, pixels = Int((side * displayScale).rounded(.up))
            image = await Task.detached(priority: .userInitiated) { OpusFormat.decodeDataURLImage(source, maxPixelSize: pixels) }.value
        }
    }
}

struct OpusTagField: View {
    let descriptor: ControlDescriptor
    let store: ControlStore
    @State private var draft = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        let pageValue = store.stringValue(for: descriptor.id)
        let isPlain = ["filename", "date", "integer"].contains(descriptor.inputKind)
        VStack(alignment: .leading, spacing: 4) {
            Text(descriptor.label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField("", text: $draft, axis: descriptor.inputKind == "multiline" ? .vertical : .horizontal)
                .lineLimit(1...8)
                .keyboardType(descriptor.inputKind == "integer" ? .numberPad : descriptor.inputKind == "date" ? .numbersAndPunctuation : .default)
                .textInputAutocapitalization(isPlain ? .never : .sentences)
                .autocorrectionDisabled(isPlain)
                .submitLabel(.done)
                .focused($isFocused)
                .frame(minHeight: 32)
                .accessibilityLabel(descriptor.label)
                .accessibilityIdentifier("control.\(descriptor.id)")
            Rectangle()
                .fill(isFocused ? AnyShapeStyle(.primary) : AnyShapeStyle(.quaternary))
                .frame(height: 1)
        }
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .disabled(!descriptor.isEnabled)
        .onAppear { draft = pageValue }
        .onChange(of: pageValue) { _, value in
            if let resolved = Self.resolvedDraftOnPageChange(currentDraft: draft, newValue: value, isFocused: isFocused) { draft = resolved }
        }
        .onChange(of: store.metadataResetGeneration) { draft = store.stringValue(for: descriptor.id) }
        .onChange(of: draft) { _, value in
            if value != pageValue { store.trigger(descriptor.id, value: .string(value)) }
        }
        .onChange(of: isFocused) { _, focused in
            if !focused { draft = store.stringValue(for: descriptor.id) }
        }
    }

    static func resolvedDraftOnPageChange(currentDraft: String, newValue: String, isFocused: Bool) -> String? {
        isFocused || currentDraft == newValue ? nil : newValue
    }
}


struct OpusAboutSheet: View {
    static let privacyPolicyURLString = "https://shrinker.video/privacy"
    static var privacyPolicyURL: URL? { URL(string: privacyPolicyURLString) }

    let appVersion: String
    let mplNoticeText: String
    let thirdPartyNoticesText: String
    var diagnosticsStore: OpusDiagnosticsStore = .shared
    @State private var reports = false
    @State private var showsLicenses = false

    nonisolated static func combinedLicensesText(mplNoticeText: String, thirdPartyNoticesText: String) -> String {
        let notices = thirdPartyNoticesText.trimmingCharacters(in: .whitespacesAndNewlines)
        let mpl = mplNoticeText.trimmingCharacters(in: .whitespacesAndNewlines)
        if notices.isEmpty { return mpl }
        if mpl.isEmpty || notices.contains(mpl) { return notices }
        return "\(notices)\n\n\(mpl)"
    }

    var body: some View {
        OpusSheet(title: "About", id: "opus.about", isSecond: true) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Opus Converter \(appVersion)").foregroundStyle(.secondary).modifier(OpusSheetRow())
                if let url = Self.privacyPolicyURL {
                    Link(destination: url) { Text("Privacy Policy").modifier(OpusSheetRow()) }
                        .accessibilityIdentifier("opus.privacyPolicy")
                }
                Button { showsLicenses = true } label: { Text("Licenses").modifier(OpusSheetRow()) }
                    .accessibilityIdentifier("opus.licenses")
                Button { reports = true } label: { Text("Report").modifier(OpusSheetRow()) }
                    .accessibilityIdentifier("opus-feedback")
                ShareLink(item: diagnosticsStore.reportText(appVersion: appVersion)) { Text("Share Diagnostics").modifier(OpusSheetRow()) }
                    .accessibilityIdentifier("opus.shareDiagnostics")
            }
            .buttonStyle(.plain)
            .padding(.horizontal, OpusSheet<EmptyView>.margin)
        }
        .sheet(isPresented: $reports) { OpusFeedbackSheet() }
        .sheet(isPresented: $showsLicenses) {
            OpusSheet(title: "Licenses", id: "opus.licenses", isTall: true) {
                Text(Self.combinedLicensesText(mplNoticeText: mplNoticeText, thirdPartyNoticesText: thirdPartyNoticesText))
                    .font(.footnote)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, OpusSheet<EmptyView>.margin)
                    .padding(.vertical, 12)
                    .accessibilityIdentifier("opus.licenseText")
            }
        }
    }
}
