// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit
import UniformTypeIdentifiers

private struct WatercolorCanvasDarkKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var watercolorCanvasDark: Bool {
        get { self[WatercolorCanvasDarkKey.self] }
        set { self[WatercolorCanvasDarkKey.self] = newValue }
    }
}

enum WatercolorStudioGlass {
    static let darkOnLightPaperTint = Color(red: 0.06, green: 0.06, blue: 0.07).opacity(0.78)
    static let highContrastDarkOnLightPaperTint = Color(red: 0.04, green: 0.04, blue: 0.05).opacity(0.90)

    static func needsDarkScrim(colorScheme: ColorScheme, canvasDark: Bool) -> Bool {
        colorScheme == .dark && !canvasDark
    }

    static func glass(
        colorScheme: ColorScheme,
        canvasDark: Bool,
        contrast: ColorSchemeContrast = .standard,
        interactive: Bool = false
    ) -> Glass {
        var base: Glass = .regular
        if needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark) {
            base = base.tint(contrast == .increased ? highContrastDarkOnLightPaperTint : darkOnLightPaperTint)
        } else if contrast == .increased {
            base = base.tint(colorScheme == .dark ? Color.black.opacity(0.45) : Color.white.opacity(0.42))
        }
        return interactive ? base.interactive() : base
    }

    static func secondaryForeground(
        colorScheme: ColorScheme,
        canvasDark: Bool,
        contrast: ColorSchemeContrast = .standard
    ) -> Color {
        if contrast == .increased {
            return needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark) ? Color.white : Color.primary
        }
        return needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark)
            ? Color.white.opacity(0.82)
            : Color.secondary
    }
}

struct WatercolorPresentationSurfaceModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if colorScheme == .dark {
            content.presentationBackground(.ultraThickMaterial)
        } else {
            content
        }
    }
}

struct WatercolorSheetPresentationModifier: ViewModifier {
    let compactDetents: Set<PresentationDetent>
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    nonisolated static func detents(
        compactDetents: Set<PresentationDetent> = [.medium, .large],
        idiom: UIUserInterfaceIdiom,
        horizontalSizeClass: UserInterfaceSizeClass?,
        isAccessibilitySize: Bool
    ) -> Set<PresentationDetent> {
        if isAccessibilitySize || (idiom == .pad && horizontalSizeClass != .compact) {
            return [.large]
        }
        return compactDetents
    }

    func body(content: Content) -> some View {
        let active = Self.detents(
            compactDetents: compactDetents,
            idiom: UIDevice.current.userInterfaceIdiom,
            horizontalSizeClass: horizontalSizeClass,
            isAccessibilitySize: dynamicTypeSize.isAccessibilitySize
        )
        content
            .presentationDetents(active)
            .presentationSizing(.form)
    }
}

extension View {
    func watercolorSheetPresentation(_ compactDetents: Set<PresentationDetent> = [.medium, .large]) -> some View {
        modifier(WatercolorSheetPresentationModifier(compactDetents: compactDetents))
    }
}

extension View {
    func watercolorPresentationSurface() -> some View {
        modifier(WatercolorPresentationSurfaceModifier())
    }
}

struct WatercolorStudio: View {
    @Bindable var store: ControlStore
    let wide: Bool
    let duo: Bool

    private struct ImportedImagePayload: Encodable, Sendable {
        let name: String
        let mime: String
        let base64: String
    }

    private enum StudioImportKind: Equatable, Sendable {
        case brushTip
        case canvasImage
    }

    private enum StudioSheet: String, Identifiable {
        case wells
        case feedback
        case licenses
        case angleDial
        case brushText
        case findMix
        case palettes
        case timelapse
        case selectionStyle
        case labelEdit
        case newText
        case drawTool

        var id: String { rawValue }
    }

    private enum PendingExactFollowUp {
        case findMix
        case palettes
        case importBrush
        case importPicture
    }

    @State private var tray: String?
    @State private var showingExact = false
    @State private var wellsOpen = false
    @State private var activeSheet: StudioSheet?
    @State private var pendingExactFollowUp: PendingExactFollowUp?
    @State private var showingLayers = false
    @State private var activeImporter: StudioImportKind?
    @State private var activeImportTask: Task<Void, Never>?
    @State private var resolvedConfirmIds: Set<String> = []
    @State private var containerWidth: CGFloat = 1024
    @State private var morePresentation = WatercolorMorePresentation()
    @State private var recent: [String] = []
    @State private var unavailableNotice = 0
    @State private var showingUnavailableNotice = false
    @Namespace private var topBarGlass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    private var canvasDark: Bool {
        store.state?.boolValue(for: "canvasDark") == true
    }

    private func studioGlass(interactive: Bool = false) -> Glass {
        WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: interactive
        )
    }

    nonisolated static func usesWideChrome(wide: Bool, containerWidth: CGFloat) -> Bool {
        wide && containerWidth >= 420
    }

    private var usesWideChrome: Bool {
        Self.usesWideChrome(wide: wide, containerWidth: containerWidth)
    }

    private var docksWellsAlongsidePaper: Bool {
        wide && containerWidth >= 560
    }

    var body: some View {
        ZStack {
            if docksWellsAlongsidePaper && wellsOpen {
                HStack(spacing: 0) {
                    WatercolorWells(store: store)
                        .padding(20)
                        .glassEffect(studioGlass(), in: .rect(cornerRadius: 32))
                        .nativeHitRegion()
                        .frame(width: 236)
                        .padding(.vertical, 70)
                        .padding(.horizontal, 16)
                    Spacer(minLength: 0)
                }
                .transition(arriving(.move(edge: .leading).combined(with: .opacity)))
            }
            GeometryReader { proxy in
                if let anchor = store.ringAnchor {
                    let reach = WatercolorPaintRing.reach
                    let minY = max(reach, 56 + reach * 0.5)
                    let maxY = max(minY, proxy.size.height - reach - 92)
                    let spot = CGPoint(
                        x: min(max(anchor.x, reach), max(reach, proxy.size.width - reach)),
                        y: min(max(anchor.y, minY), maxY))
                    let origin = UnitPoint(x: spot.x / max(proxy.size.width, 1), y: spot.y / max(proxy.size.height, 1))
                    WatercolorPaintRing(store: store, recent: recent) { tray = "brush" }
                        .nativeHitRegion()
                        .position(spot)
                        .transition(arriving(.scale(scale: 0.4, anchor: origin).combined(with: .opacity)))
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
            VStack(spacing: 10) {
                HStack(alignment: .center, spacing: 8) {
                    WatercolorToolMenu(store: store) { toolId in
                        tray = nil
                        if toolId == "image" {
                            activeImporter = .canvasImage
                        } else {
                            Task { await store.invoke("drawTool", .string(toolId)) }
                        }
                    }
                    .nativeHitRegion()
                    Spacer(minLength: 0)
                    GlassEffectContainer(spacing: 8) {
                        HStack(alignment: .center, spacing: 8) {
                            if store.zoomPercent != 100 {
                                WatercolorZoomFitPill(store: store)
                                    .glassEffectID("zoomFit", in: topBarGlass)
                            }
                            WatercolorLayersButton(store: store) {
                                if usesWideChrome {
                                    showingLayers.toggle()
                                } else {
                                    showingLayers = true
                                }
                            }
                            .glassEffectID("layers", in: topBarGlass)
                            .popover(
                                isPresented: Binding(
                                    get: { usesWideChrome && showingLayers },
                                    set: { showingLayers = $0 }
                                ),
                                attachmentAnchor: .rect(.bounds),
                                arrowEdge: .top
                            ) {
                                WatercolorLayersSheet(store: store, isPopover: true)
                            }
                            WatercolorDocumentMenu(
                                store: store,
                                timelapseSheet: sheetBinding(.timelapse),
                                compact: !usesWideChrome,
                                glassNamespace: topBarGlass
                            )
                        }
                    }
                    .nativeHitRegion()
                }
                .padding(.horizontal, 16)
                WatercolorActiveModeBanner(store: store) { activeSheet = .brushText }
                    .nativeHitRegion()
                if let progress = store.progressState {
                    WatercolorProgressLine(store: store, progress: progress)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                } else if let notice = store.studioNotice {
                    WatercolorNoticeLine(store: store, notice: notice)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                } else if let recovery = store.recoveryOffer {
                    WatercolorRecoveryLine(store: store, offer: recovery)
                        .nativeHitRegion()
                        .transition(arriving(.move(edge: .top).combined(with: .opacity)))
                }
                Spacer(minLength: 0)
                if showingUnavailableNotice {
                    WatercolorMoreInRapier()
                        .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
                }
                if store.activeDrawTool == "select", store.pendingConfirm == nil, let selection = store.selectionInfo {
                    WatercolorSelectionBar(
                        store: store,
                        selection: selection,
                        onOpenStyle: { activeSheet = .selectionStyle },
                        onEditLabel: { activeSheet = .labelEdit }
                    )
                    .nativeHitRegion()
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
                }
                trayView
                    .nativeHitRegion()
                bar
            }
            .padding(.top, 8)
            .padding(.bottom, wide ? 18 : 10)
        }
        .environment(\.watercolorCanvasDark, canvasDark)
        .animation(motion(0.32, 0.18), value: tray)
        .animation(motion(0.36, 0.12), value: wellsOpen)
        .animation(motion(0.3, 0.2), value: store.ringAnchor)
        .animation(motion(0.3, 0.1), value: showingUnavailableNotice)
        .animation(motion(0.3, 0.12), value: store.recoveryOffer)
        .animation(motion(0.3, 0.12), value: store.studioNotice)
        .animation(motion(0.3, 0.12), value: store.progressState)
        .animation(motion(0.28, 0.14), value: store.zoomPercent != 100)
        .sheet(isPresented: $showingExact, onDismiss: {
            guard let next = pendingExactFollowUp else { return }
            pendingExactFollowUp = nil
            switch next {
            case .findMix: activeSheet = .findMix
            case .palettes: activeSheet = .palettes
            case .importBrush: activeImporter = .brushTip
            case .importPicture: activeImporter = .canvasImage
            }
        }) {
            WatercolorExactValues(
                store: store,
                onStartFindMix: {
                    pendingExactFollowUp = .findMix
                    showingExact = false
                },
                onOpenPalettes: {
                    pendingExactFollowUp = .palettes
                    showingExact = false
                },
                onStartResize: {
                    showingExact = false
                    Task { await store.invoke("canvas.resize", .string("start")) }
                },
                onImportBrush: {
                    pendingExactFollowUp = .importBrush
                    showingExact = false
                },
                onImportPicture: {
                    pendingExactFollowUp = .importPicture
                    showingExact = false
                }
            )
        }
        .sheet(item: $activeSheet) { sheet in
            studioSheetContent(for: sheet)
        }
        .sheet(item: Binding(
            get: { store.pendingTextEdit },
            set: { next in
                if next == nil, let pending = store.pendingTextEdit {
                    Task { await store.resolveTextEdit(requestId: pending.requestId, accepted: false, text: "") }
                }
            }
        )) { pending in
            WatercolorLabelEditSheet(
                store: store,
                initialText: pending.initialText,
                isNewText: pending.isNew,
                pendingEdit: pending
            )
        }
        .sheet(isPresented: Binding(
            get: { !usesWideChrome && showingLayers },
            set: { showingLayers = $0 }
        )) {
            WatercolorLayersSheet(store: store, isPopover: false)
        }
        .fileImporter(
            isPresented: Binding(
                get: { activeImporter != nil },
                set: { if !$0 { activeImporter = nil } }
            ),
            allowedContentTypes: importerContentTypes(for: activeImporter),
            allowsMultipleSelection: false
        ) { result in
            let mode = activeImporter
            activeImporter = nil
            handleImportedFile(result, mode: mode)
        }
        .onChange(of: store.state?.stringValue(for: "pigment")) { _, pigment in
            if let pigment { remember(pigment) }
        }
        .onChange(of: store.state?.stringValue(for: "tool")) { _, nextTool in
            if nextTool == "text", (store.state?.stringValue(for: "brushText") ?? "").isEmpty {
                activeSheet = .brushText
            }
        }
        .onChange(of: store.brushTextRequestSeq) { oldSeq, newSeq in
            if newSeq > oldSeq && newSeq > 0 {
                activeSheet = .brushText
            }
        }
        .onChange(of: store.state?.stringValue(for: "findMixHex")) { _, hex in
            if let hex, !hex.isEmpty, activeSheet != .findMix {
                activeSheet = .findMix
            }
        }
        .onChange(of: store.unavailableOptionTaps) { _, _ in showUnavailableNotice() }
        .onChange(of: store.studioNotice) { _, notice in
            if let notice, UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .announcement, argument: notice.message)
            }
        }
        .onChange(of: store.recoveryOffer) { _, offer in
            if let offer, UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .announcement, argument: "\(offer.message). \(offer.actionLabel)")
            }
        }
        .onChange(of: store.presentedGroupPopover) { _, target in
            guard let target else {
                tray = nil
                return
            }
            let customTrays: Set<String> = ["drawColor", "shapeKinds", "paintBrushes"]
            tray = (customTrays.contains(target) || store.control(id: target) != nil) ? target : "pigment"
        }
        .onChange(of: store.activeDrawTool) { _, _ in
            tray = nil
        }
        .onChange(of: tray) { oldTray, open in
            if store.presentedGroupPopover != open {
                store.presentedGroupPopover = open
            }
            if oldTray != nil && oldTray != open {
                hideUnavailableNotice()
            }
        }
        .onAppear {
            wellsOpen = duo
            #if DEBUG
            let arguments = ProcessInfo.processInfo.arguments
            if arguments.contains("-WatercolorDuoWells") { wellsOpen = true }
            if arguments.contains("-WatercolorShowSwatches") { tray = "pigment" }
            if arguments.contains("-WatercolorShowBrushes") { tray = "brush" }
            if arguments.contains("-WatercolorShowRing") { store.ringAnchor = CGPoint(x: 420, y: 480) }
            if arguments.contains("-WatercolorShowMoreInRapier") { showingUnavailableNotice = true }
            if arguments.contains("-WatercolorShowBrushText") { activeSheet = .brushText }
            if arguments.contains("-WatercolorShowTimelapse") { activeSheet = .timelapse }
            if arguments.contains("-WatercolorShowPalettes") { activeSheet = .palettes }
            #endif
        }
    }

    private func sheetBinding(_ sheet: StudioSheet) -> Binding<Bool> {
        Binding(
            get: { activeSheet == sheet },
            set: { presented in
                if presented {
                    activeSheet = sheet
                } else if activeSheet == sheet {
                    activeSheet = nil
                }
            }
        )
    }

    @ViewBuilder
    private func studioSheetContent(for sheet: StudioSheet) -> some View {
        switch sheet {
        case .wells:
            WatercolorWellsSheet(store: store)
        case .feedback:
            WatercolorFeedbackSheet()
        case .licenses:
            WatercolorLicensesSheet()
        case .angleDial:
            WatercolorAngleDialSheet(store: store)
        case .brushText:
            WatercolorBrushTextSheet(store: store)
        case .findMix:
            WatercolorFindMixSheet(store: store) {
                Task { await store.invoke("findMix.start") }
            }
        case .palettes:
            WatercolorPalettesSheet(store: store)
        case .timelapse:
            WatercolorTimelapseSheet(store: store)
        case .selectionStyle:
            WatercolorSelectionStyleSheet(store: store)
        case .labelEdit:
            WatercolorLabelEditSheet(
                store: store,
                initialText: store.selectionInfo?.label ?? "",
                isNewText: false
            )
        case .newText:
            WatercolorLabelEditSheet(
                store: store,
                initialText: "",
                isNewText: true
            )
        case .drawTool:
            WatercolorDrawToolSheet(store: store)
        }
    }


    private var bar: some View {
        ViewThatFits(in: .horizontal) {
            studioBar(compact: false)
            studioBar(compact: true)
            studioBar(compact: true, stacked: true)
        }
        .background {
            WatercolorMorePopoverPresenter(
                store: store,
                wellsSheet: usesWideChrome ? nil : sheetBinding(.wells),
                feedbackSheet: sheetBinding(.feedback),
                licensesSheet: sheetBinding(.licenses),
                presentation: morePresentation
            )
                .allowsHitTesting(false)
        }
        .alert(
            store.pendingConfirm?.title ?? "",
            isPresented: confirmPresented,
            presenting: store.pendingConfirm
        ) { confirm in
            Button(confirm.confirmLabel, role: confirm.destructive ? .destructive : nil) {
                finishConfirm(confirm, accepted: .bool(true))
            }
            if let secondary = confirm.secondaryLabel, !secondary.isEmpty {
                Button(secondary) {
                    finishConfirm(confirm, accepted: .string("secondary"))
                }
            }
            if let third = confirm.thirdLabel, !third.isEmpty {
                Button(third) {
                    finishConfirm(confirm, accepted: .string("third"))
                }
            }
            Button("Cancel", role: .cancel) {
                finishConfirm(confirm, accepted: .bool(false))
            }
        } message: { confirm in
            if !confirm.message.isEmpty {
                Text(confirm.message)
            }
        }
        .nativeHitRegion()
        .padding(.horizontal, 8)
    }

    private var confirmPresented: Binding<Bool> {
        Binding(
            get: {
                guard let confirm = store.pendingConfirm else { return false }
                return !resolvedConfirmIds.contains(confirm.requestId)
            },
            set: { shown in
                if !shown, let confirm = store.pendingConfirm, !resolvedConfirmIds.contains(confirm.requestId) {
                    finishConfirm(confirm, accepted: .bool(false))
                }
            }
        )
    }

    private func finishConfirm(_ confirm: WatercolorConfirmRequest, accepted: ControlValue) {
        guard !resolvedConfirmIds.contains(confirm.requestId) else { return }
        resolvedConfirmIds.insert(confirm.requestId)
        Task {
            await store.resolveConfirm(requestId: confirm.requestId, accepted: accepted)
        }
    }

    private func studioBar(compact: Bool, stacked: Bool = false) -> some View {
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: compact ? 6 : 10))
        let drawTool = store.activeDrawTool
        return GlassEffectContainer(spacing: 10) {
            layout {
                leadingToolCapsule(drawTool: drawTool, compact: compact)
                    .padding(.horizontal, compact ? 4 : 6)
                    .glassEffect(studioGlass(interactive: true), in: .capsule)

                HStack(spacing: compact ? 6 : 10) {
                    HStack(spacing: compact ? 0 : 2) {
                        action("undo", id: "wc-undo")
                        action("redo", id: "wc-redo")
                        if drawTool == "water" || drawTool == "paint" {
                            action("set", id: "wc-set")
                        }
                    }
                    .padding(.horizontal, compact ? 4 : 6)
                    .glassEffect(studioGlass(interactive: true), in: .capsule)

                    if usesWideChrome, drawTool == "water", store.control(id: "well") != nil {
                        let wellsShown = docksWellsAlongsidePaper ? wellsOpen : activeSheet == .wells
                        Button {
                            if docksWellsAlongsidePaper {
                                wellsOpen.toggle()
                            } else {
                                activeSheet = .wells
                            }
                        } label: {
                            Image(systemName: "circle.grid.2x1")
                                .symbolVariant(wellsShown ? .fill : .none)
                                .font(.system(size: 17, weight: .medium))
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(wellsShown ? "Hide Mixing Wells" : "Show Mixing Wells")
                        .accessibilityHint("Shows or hides your mixing wells")
                        .accessibilityIdentifier("wc-wells-toggle")
                        .accessibilityShowsLargeContentViewer {
                            Label(wellsShown ? "Hide Mixing Wells" : "Show Mixing Wells", systemImage: "circle.grid.2x1")
                        }
                        .glassEffect(studioGlass(interactive: true), in: .circle)
                    }

                    WatercolorMoreMenu(presentation: morePresentation)
                        .glassEffect(studioGlass(interactive: true), in: .circle)
                }
            }
        }
        .fixedSize()
        .foregroundStyle(.primary)
        .sensoryFeedback(.selection, trigger: tray)
    }

    @ViewBuilder
    private func leadingToolCapsule(drawTool: String, compact: Bool) -> some View {
        let drawInkColor = NativeSwatchColor.color(fromHex: store.state?.stringValue(for: "drawInk") ?? "#1c1c1e")
        switch drawTool {
        case "water":
            HStack(spacing: compact ? 0 : 2) {
                if let brush = store.control(id: "brush") {
                    Button { toggle("brush") } label: {
                        WatercolorBrushIcon(option: selected(brush), fallback: brush.symbol, size: 22)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(selected(brush)?.label ?? brush.label)
                    .accessibilityHint("Opens or closes the brush tray")
                    .accessibilityIdentifier("wc-brush")
                    .accessibilityShowsLargeContentViewer {
                        Label(selected(brush)?.label ?? brush.label, systemImage: brush.symbol ?? "paintbrush.pointed")
                    }
                }
                if let pigment = store.control(id: "pigment") {
                    Button { toggle("pigment") } label: {
                        Circle()
                            .fill(brushColor)
                            .frame(width: 26, height: 26)
                            .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2))
                            .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(selected(pigment)?.label ?? pigment.label)
                    .accessibilityHint("Opens or closes the pigment tray")
                    .accessibilityIdentifier("wc-color")
                    .accessibilityShowsLargeContentViewer {
                        Label(selected(pigment)?.label ?? pigment.label, systemImage: pigment.symbol ?? "paintpalette")
                    }
                }
                if store.control(id: "size") != nil {
                    WatercolorSizeWaterPill(store: store, color: brushColor, compact: compact) { showingExact = true }
                }
            }
        case "brush":
            let mode = store.state?.stringValue(for: "penMode") ?? "brush"
            let modeTitle = WatercolorDrawToolSheet.penModeLabel(for: mode)
            let nib = Int((store.state?.doubleValue(for: "drawNib") ?? 9).rounded())
            HStack(spacing: compact ? 2 : 4) {
                Menu {
                    ForEach(WatercolorDrawToolSheet.penModes, id: \.id) { item in
                        Button {
                            Task { await store.invoke("pen.mode", .string(item.id)) }
                        } label: {
                            if item.id == mode {
                                Label(item.label, systemImage: "checkmark")
                            } else {
                                Text(item.label)
                            }
                        }
                    }
                } label: {
                    Text(modeTitle)
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                }
                .accessibilityLabel("Pen mode: \(modeTitle)")
                .accessibilityHint("Chooses Ink pen, Writing pen, Fine pen, or Line")
                .accessibilityIdentifier("wc-pen-mode")

                drawColorButton(color: drawInkColor)

                Button { activeSheet = .drawTool } label: {
                    Text("\(nib) pt")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                }
                .accessibilityLabel("Pen width \(nib) points")
                .accessibilityHint("Opens pen width and smoothing settings")
                .accessibilityIdentifier("wc-draw-size")
            }
        case "paint":
            let paintSize = Int((store.state?.doubleValue(for: "paintSize") ?? 50).rounded())
            HStack(spacing: compact ? 2 : 4) {
                Button { toggle("paintBrushes") } label: {
                    Image(systemName: "paintbrush.pointed")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Raster brushes")
                .accessibilityHint("Opens or closes the brush tray")
                .accessibilityIdentifier("wc-paint-brush")
                .accessibilityShowsLargeContentViewer {
                    Label("Raster brushes", systemImage: "paintbrush.pointed")
                }

                drawColorButton(color: drawInkColor)

                Button { activeSheet = .drawTool } label: {
                    Text("\(paintSize)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                }
                .accessibilityLabel("Brush size \(paintSize)")
                .accessibilityHint("Opens size, angle, and paint load settings")
                .accessibilityIdentifier("wc-paint-controls")
            }
        case "shape":
            let kind = store.state?.stringValue(for: "shapeKind") ?? "rect"
            let symbol = WatercolorShapeKindTray.shapeKinds.first(where: { $0.id == kind })?.symbol ?? "square.on.circle"
            HStack(spacing: compact ? 2 : 4) {
                Button { toggle("shapeKinds") } label: {
                    Image(systemName: symbol)
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Shape kind")
                .accessibilityHint("Opens or closes the shape tray")
                .accessibilityIdentifier("wc-shape-kind")
                .accessibilityShowsLargeContentViewer {
                    Label("Shape kind", systemImage: symbol)
                }

                drawColorButton(color: drawInkColor)

                Button { activeSheet = .drawTool } label: {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Shape options")
                .accessibilityHint("Opens stroke width and snapping options")
                .accessibilityIdentifier("wc-shape-options")
                .accessibilityShowsLargeContentViewer {
                    Label("Shape options", systemImage: "slider.horizontal.3")
                }
            }
        case "text":
            HStack(spacing: compact ? 2 : 4) {
                Button { activeSheet = .newText } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 17, weight: .semibold))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Add text")
                .accessibilityHint("Places new text on the painting")
                .accessibilityIdentifier("wc-text-add")
                .accessibilityShowsLargeContentViewer {
                    Label("Add text", systemImage: "plus")
                }

                drawColorButton(color: drawInkColor)

                Button { activeSheet = .drawTool } label: {
                    Image(systemName: "textformat.size")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Text style")
                .accessibilityHint("Opens font, size, and alignment settings")
                .accessibilityIdentifier("wc-text-style")
                .accessibilityShowsLargeContentViewer {
                    Label("Text style", systemImage: "textformat.size")
                }
            }
        case "erase":
            let nib = Int((store.state?.doubleValue(for: "drawNib") ?? 9).rounded())
            Button { activeSheet = .drawTool } label: {
                HStack(spacing: 6) {
                    Image(systemName: "eraser")
                        .font(.system(size: 16, weight: .medium))
                    Text("\(nib) pt")
                        .font(.caption.weight(.semibold).monospacedDigit())
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .frame(minHeight: 44)
            }
            .accessibilityLabel("Eraser settings")
            .accessibilityHint("Opens eraser size and edge settings")
            .accessibilityIdentifier("wc-erase-controls")
        case "select":
            HStack(spacing: compact ? 2 : 4) {
                Button {
                    if store.selectionInfo != nil {
                        Task { await store.invoke("selection.clear") }
                    } else {
                        Task { await store.invoke("selection.selectAll") }
                    }
                } label: {
                    Text(store.selectionInfo != nil ? "Deselect" : "Select All")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                }
                .accessibilityHint(store.selectionInfo != nil ? "Clears the active selection" : "Selects every shape and stroke")
                .accessibilityIdentifier("wc-select-toggle-all")

                Button { activeSheet = .drawTool } label: {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Select options")
                .accessibilityHint("Opens snapping, select all, and unlock options")
                .accessibilityIdentifier("wc-select-options")
                .accessibilityShowsLargeContentViewer {
                    Label("Select options", systemImage: "slider.horizontal.3")
                }
            }
        case "effects":
            let type = store.state?.stringValue(for: "effectType") ?? "copier"
            let label = type == "refraction" ? "Refracted" : (type == "liquid" ? "Liquid" : "Copy")
            Button { activeSheet = .drawTool } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 16, weight: .medium))
                    Text(label)
                        .font(.caption.weight(.semibold))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .frame(minHeight: 44)
            }
            .accessibilityLabel("Effects settings")
            .accessibilityHint("Opens canvas effect type and strength")
            .accessibilityIdentifier("wc-effects-controls")
        default:
            Button { activeSheet = .drawTool } label: {
                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: 17, weight: .medium))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Tool options")
            .accessibilityHint("Opens settings for the active tool")
        }
    }

    private func drawColorButton(color: Color) -> some View {
        Button { toggle("drawColor") } label: {
            Circle()
                .fill(color)
                .frame(width: 24, height: 24)
                .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 2))
                .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Color")
        .accessibilityHint("Opens or closes the color tray")
        .accessibilityIdentifier("wc-draw-color")
        .accessibilityShowsLargeContentViewer {
            Label("Color", systemImage: "paintpalette")
        }
    }

    private func action(_ id: String, id identifier: String) -> some View {
        let control = store.control(id: id)
        return Button { run(id) } label: {
            Image(systemName: control?.symbol ?? "circle")
                .font(.system(size: 17, weight: .medium))
                .frame(width: 44, height: 44)
        }
        .disabled(control.map { !store.isActionInteractive($0) } ?? true)
        .accessibilityLabel(control?.label ?? id)
        .accessibilityHint(Self.actionAccessibilityHint(for: id, fallbackLabel: control?.label))
        .accessibilityIdentifier(identifier)
        .accessibilityShowsLargeContentViewer {
            Label(control?.label ?? id, systemImage: control?.symbol ?? "circle")
        }
    }


    nonisolated static func actionAccessibilityHint(for id: String, fallbackLabel: String?) -> String {
        switch id {
        case "undo":
            return "Undoes the last change"
        case "redo":
            return "Redoes the last undone change"
        case "set":
            return "Dries and commits wet paint to the paper"
        default:
            return "Runs \(fallbackLabel ?? id)"
        }
    }

    static func shouldDismissTray(trayId: String, afterChoosing option: ControlOptionDescriptor) -> Bool {
        trayId != "pigment" && !option.isUnavailable
    }

    @ViewBuilder private var trayView: some View {
        if let id = tray {
            if id == "drawColor" {
                WatercolorDrawColorTray(store: store, onStartDropper: { tray = nil })
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if id == "shapeKinds" {
                WatercolorShapeKindTray(store: store) { tray = nil }
                    .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if id == "paintBrushes" {
                WatercolorPaintBrushTray(
                    store: store,
                    onOpenAngleDial: {
                        tray = nil
                        activeSheet = .angleDial
                    },
                    onChoose: { tray = nil }
                )
                .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            } else if let control = store.control(id: id) {
                let options = store.options(for: control)
                let current = store.selectedOptionId(for: control)
                Group {
                    if id == "pigment" {
                        WatercolorSwatchTray(options: options, selected: current) { option in choose(id, option) }
                    } else {
                        WatercolorBrushTray(
                            store: store,
                            options: options,
                            selected: current,
                            fallback: control.symbol,
                            onOpenAngleDial: {
                                tray = nil
                                activeSheet = .angleDial
                            }
                        ) { option in
                            choose(id, option)
                            if Self.shouldDismissTray(trayId: id, afterChoosing: option) {
                                tray = nil
                            }
                        }
                    }
                }
                .transition(arriving(.move(edge: .bottom).combined(with: .opacity)))
            }
        }
    }


    private var brushColor: Color {
        if let hex = store.state?.stringValue(for: "pigmentHex"), !hex.isEmpty { return NativeSwatchColor.color(fromHex: hex) }
        guard let pigment = store.control(id: "pigment") else { return .secondary }
        return NativeSwatchColor.color(fromHex: selected(pigment)?.swatch?.srgb)
    }

    private func selected(_ control: ControlDescriptor) -> ControlOptionDescriptor? {
        let id = store.selectedOptionId(for: control)
        return store.options(for: control).first { $0.id == id }
    }

    private func toggle(_ id: String) {
        tray = tray == id ? nil : id
    }

    private func motion(_ duration: Double, _ bounce: Double) -> Animation {
        reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: duration, bounce: bounce)
    }

    private func arriving(_ transition: AnyTransition) -> AnyTransition {
        reduceMotion ? .opacity : transition
    }

    private func choose(_ id: String, _ option: ControlOptionDescriptor) {
        if !option.isUnavailable {
            hideUnavailableNotice()
        }
        Task { await store.invoke(id, .string(option.id)) }
    }

    private func run(_ id: String, value: ControlValue? = nil) {
        Task { await store.invoke(id, value) }
    }

    private func remember(_ id: String) {
        recent.removeAll { $0 == id }
        recent.insert(id, at: 0)
        if recent.count > 5 { recent.removeLast(recent.count - 5) }
    }

    private func showUnavailableNotice() {
        unavailableNotice += 1
        let shown = unavailableNotice
        showingUnavailableNotice = true
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: ControlStore.moreInRapierMessage)
        }
        Task {
            try? await Task.sleep(for: ControlStore.unavailableNoticeDuration)
            if shown == unavailableNotice { showingUnavailableNotice = false }
        }
    }

    private func hideUnavailableNotice() {
        unavailableNotice += 1
        showingUnavailableNotice = false
    }

    private func importerContentTypes(for mode: StudioImportKind?) -> [UTType] {
        var types: [UTType] = mode == .brushTip ? [.json, .image] : [.image, .svg]
        if let jxl = UTType("org.jpeg.jpeg-xl") ?? UTType(filenameExtension: "jxl"), !types.contains(jxl) {
            types.append(jxl)
        }
        return types
    }

    private func handleImportedFile(_ result: Result<[URL], Error>, mode: StudioImportKind?) {
        guard let mode else { return }
        let url: URL
        switch result {
        case .failure(let error):
            if (error as NSError).code == NSUserCancelledError {
                return
            }
            store.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            return
        case .success(let urls):
            guard let first = urls.first else { return }
            url = first
        }

        activeImportTask?.cancel()
        let importMode: WatercolorStudioImportMode = mode == .brushTip ? .brushTip : .canvasImage
        let progressLabel = importMode == .brushTip ? "Importing brush…" : "Importing picture…"
        let storeRef = store

        let task = Task { @MainActor in
            let bgGuard = BackgroundTaskGuard(name: "app.watercolor.studio-import")
            let worker = Task.detached(priority: .userInitiated) {
                try WatercolorImageAdmission.prepareStudioImport(from: url, mode: importMode)
            }
            bgGuard.beginIfNeeded {
                worker.cancel()
            }
            storeRef.setLocalProgress(
                WatercolorProgressState(label: progressLabel, fraction: nil, cancellable: true),
                onCancel: { worker.cancel() }
            )
            defer {
                storeRef.setLocalProgress(nil)
                bgGuard.endIfNeeded()
            }

            do {
                let prepared = try await worker.value
                try Task.checkCancellation()
                let payload = ImportedImagePayload(
                    name: prepared.name,
                    mime: prepared.mime,
                    base64: prepared.data.base64EncodedString()
                )
                guard let jsonString = ControlStore.encodePayload(payload) else {
                    storeRef.postLocalNotice("Watercolor could not open that file.")
                    return
                }
                let command = importMode == .brushTip ? "brush.add" : "canvas.addImage"
                let invokeRes = await storeRef.invoke(command, .string(jsonString))
                if !invokeRes.ok,
                   invokeRes.reason != "cancelled",
                   invokeRes.reason != "reloaded" {
                    storeRef.postLocalNotice("Watercolor could not add that file to the painting.")
                }
            } catch is CancellationError {
                if bgGuard.didExpire {
                    storeRef.postLocalNotice(WatercolorImageAdmission.backgroundInterruptedMessage)
                }
            } catch {
                if bgGuard.didExpire {
                    storeRef.postLocalNotice(WatercolorImageAdmission.backgroundInterruptedMessage)
                } else {
                    storeRef.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
                }
            }
        }
        activeImportTask = task
    }
}

@MainActor
private final class WatercolorMorePresentation {
    weak var controller: WatercolorMorePopoverController?

    func toggle() { controller?.toggleMore() }
}

private struct WatercolorMoreMenu: View {
    let presentation: WatercolorMorePresentation

    var body: some View {
        Button { presentation.toggle() } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("More")
        .accessibilityHint("Opens Clear, Feedback, and studio controls")
        .accessibilityIdentifier("wc-more")
        .accessibilityShowsLargeContentViewer {
            Label("More", systemImage: "ellipsis")
        }
    }
}

private struct WatercolorMorePopoverPresenter: UIViewControllerRepresentable {
    var store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    var licensesSheet: Binding<Bool>
    let presentation: WatercolorMorePresentation

    func makeUIViewController(context: Context) -> WatercolorMorePopoverController {
        let controller = WatercolorMorePopoverController(store: store, wellsSheet: wellsSheet,
                                                         feedbackSheet: feedbackSheet, licensesSheet: licensesSheet)
        presentation.controller = controller
        return controller
    }

    func updateUIViewController(_ controller: WatercolorMorePopoverController, context: Context) {
        controller.wellsSheet = wellsSheet
        controller.feedbackSheet = feedbackSheet
        controller.licensesSheet = licensesSheet
        controller.updatePopoverSize()
    }

    static func dismantleUIViewController(_ controller: WatercolorMorePopoverController, coordinator: ()) {
        controller.closeMore(animated: false)
    }
}

private final class WatercolorMoreHostingController: UIHostingController<WatercolorMoreContents> {
    var onEscape: (() -> Void)?

    override func accessibilityPerformEscape() -> Bool {
        onEscape?()
        return true
    }
}

private final class WatercolorMorePopoverController: UIViewController, UIPopoverPresentationControllerDelegate {
    let store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    var licensesSheet: Binding<Bool>
    private var menuController: WatercolorMoreHostingController?
    private var isClosing = false

    init(store: ControlStore, wellsSheet: Binding<Bool>?, feedbackSheet: Binding<Bool>, licensesSheet: Binding<Bool>) {
        self.store = store
        self.wellsSheet = wellsSheet
        self.feedbackSheet = feedbackSheet
        self.licensesSheet = licensesSheet
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func loadView() {
        let anchor = UIView()
        anchor.backgroundColor = .clear
        anchor.isUserInteractionEnabled = false
        view = anchor
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) { (self: Self, _) in
            self.updatePopoverAppearance()
            self.updatePopoverSize()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updatePopoverSize()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        updatePopoverSize()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: any UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: { [weak self] _ in
            self?.updatePopoverSize()
        }, completion: { [weak self] _ in
            self?.updatePopoverSize()
        })
    }

    func toggleMore() {
        if menuController != nil {
            closeMore()
            return
        }
        guard view.window != nil, view.bounds.width > 0, view.bounds.height > 0 else { return }
        let contents = WatercolorMoreContents(store: store, wellsSheet: wellsSheet,
                                              feedbackSheet: feedbackSheet, licensesSheet: licensesSheet) { [weak self] action in
            self?.closeMore(then: action)
        }
        let menu = WatercolorMoreHostingController(rootView: contents)
        menu.onEscape = { [weak self] in self?.closeMore() }
        menu.modalPresentationStyle = .popover
        menu.view.backgroundColor = .clear
        guard let popover = menu.popoverPresentationController else { return }
        popover.delegate = self
        popover.sourceView = view
        popover.sourceRect = moreRect()
        popover.canOverlapSourceViewRect = false
        popover.permittedArrowDirections = .down
        popover.passthroughViews = nil
        menuController = menu
        updatePopoverAppearance()
        updatePopoverSize()
        present(menu, animated: true)
    }

    private func updatePopoverAppearance() {
        guard let menu = menuController, let popover = menu.popoverPresentationController else { return }
        let isDark = traitCollection.userInterfaceStyle == .dark
        popover.backgroundColor = isDark ? .secondarySystemBackground : nil
    }

    func updatePopoverSize() {
        guard let menu = menuController, let window = viewIfLoaded?.window else { return }
        let targetRect = moreRect()
        if let popover = menu.popoverPresentationController, popover.sourceRect != targetRect {
            popover.sourceRect = targetRect
            popover.containerView?.setNeedsLayout()
        }
        let barFrame = view.convert(view.bounds, to: window)
        let safe = window.safeAreaInsets
        let availableHeight = max(1, barFrame.minY - safe.top - 24)
        let availableWidth = max(1, window.bounds.width - safe.left - safe.right - 24)
        let rowCount = WatercolorMoreContents.rowCount(store: store, hasWells: wellsSheet != nil)
        let size = WatercolorMoreContents.preferredPopoverSize(
            rowCount: rowCount,
            availableWidth: availableWidth,
            availableHeight: availableHeight,
            traitCollection: traitCollection
        )
        if menu.preferredContentSize != size { menu.preferredContentSize = size }
    }

    private func moreRect() -> CGRect {
        let bar = view.bounds
        let width = min(44, bar.width)
        let rightToLeft = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        return CGRect(x: rightToLeft ? bar.minX : bar.maxX - width, y: bar.minY, width: width, height: bar.height)
    }

    func closeMore(animated: Bool = true, then action: (@MainActor () -> Void)? = nil) {
        guard let menu = menuController, !isClosing else { return }
        isClosing = true
        menu.dismiss(animated: animated) { [weak self] in
            guard let self else { return }
            if self.menuController === menu { self.menuController = nil }
            self.isClosing = false
            action?()
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard presentationController.presentedViewController === menuController else { return }
        menuController = nil
        isClosing = false
    }

    func popoverPresentationControllerDidDismissPopover(_ popoverPresentationController: UIPopoverPresentationController) {
        presentationControllerDidDismiss(popoverPresentationController)
    }

    func adaptivePresentationStyle(for controller: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle {
        .none
    }

    func adaptivePresentationStyle(for controller: UIPresentationController) -> UIModalPresentationStyle {
        .none
    }
}

struct WatercolorMoreContents: View {
    var store: ControlStore
    var wellsSheet: Binding<Bool>?
    var feedbackSheet: Binding<Bool>
    var licensesSheet: Binding<Bool> = .constant(false)
    let finish: (@escaping @MainActor () -> Void) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    private static let onBar: Set<String> = ["drawTool", "pigment", "brush", "well", "set"]
    private static let placedElsewhere: Set<String> = ["file", "history"]
    static let paintOrder: [String] = ["sample", "follow", "firm", "tool", "strength", "paper"]
    private static let paintRank: [String: Int] = Dictionary(uniqueKeysWithValues: paintOrder.enumerated().map { ($1, $0) })

    static func paintControls(_ store: ControlStore) -> [ControlDescriptor] {
        let items = (store.description?.controls ?? []).filter {
            !placedElsewhere.contains($0.group) && !onBar.contains($0.id) && $0.kind != .range
        }
        return items.enumerated().sorted { lhs, rhs in
            let lRank = paintRank[lhs.element.id] ?? paintOrder.count
            let rRank = paintRank[rhs.element.id] ?? paintOrder.count
            return lRank != rRank ? lRank < rRank : lhs.offset < rhs.offset
        }.map(\.element)
    }

    static func orderedItemIdentifiers(store: ControlStore, hasWells: Bool) -> [String] {
        var ids: [String] = []
        ids.append("wc-more-item-feedback")
        ids.append("wc-more-item-privacy")
        ids.append("wc-more-item-licenses")
        ids.append(contentsOf: paintControls(store).map { "wc-more-item-\($0.id)" })
        if hasWells && store.control(id: "well") != nil {
            ids.append("wc-more-item-wells")
        }
        let history = store.controls(inGroup: "history").filter { $0.id != "undo" && $0.id != "redo" }
        ids.append(contentsOf: history.map { "wc-more-item-\($0.id)" })
        return ids
    }

    static func rowCount(store: ControlStore, hasWells: Bool) -> Int {
        orderedItemIdentifiers(store: store, hasWells: hasWells).count
    }

    static func preferredPopoverSize(
        rowCount: Int,
        availableWidth: CGFloat,
        availableHeight: CGFloat,
        traitCollection: UITraitCollection
    ) -> CGSize {
        let isAX = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        let maxWidth: CGFloat = isAX ? 380 : 320
        let scaledRow = UIFontMetrics(forTextStyle: .body).scaledValue(for: 44, compatibleWith: traitCollection)
        let rowHeight = min(84, max(44, scaledRow))
        return CGSize(
            width: min(maxWidth, availableWidth),
            height: min(CGFloat(rowCount) * rowHeight + 24, availableHeight)
        )
    }

    var body: some View {
        let paint = Self.paintControls(store)
        let history = store.controls(inGroup: "history").filter { $0.id != "undo" && $0.id != "redo" }
        NavigationStack {
            List {
                Section {
                    Button { finish { feedbackSheet.wrappedValue = true } } label: {
                        row("Feedback", symbol: "bubble.left")
                    }
                    .accessibilityHint("Opens a sheet to send a bug report or note")
                    .accessibilityIdentifier("wc-more-item-feedback")
                    Button { finish { if let url = WatercolorLinks.privacy { openURL(url) } } } label: {
                        row("Privacy", symbol: "hand.raised")
                    }
                    .accessibilityHint("Opens the privacy policy in Safari")
                    .accessibilityIdentifier("wc-more-item-privacy")
                    Button { finish { licensesSheet.wrappedValue = true } } label: {
                        row("Licenses", symbol: "doc.plaintext")
                    }
                    .accessibilityHint("Opens bundled open-source licenses")
                    .accessibilityIdentifier("wc-more-item-licenses")
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .listRowBackground(Color.clear)
                Section {
                    ForEach(paint) { control in
                        paintRow(control)
                    }
                    if let wellsSheet, store.control(id: "well") != nil {
                        Button { finish { wellsSheet.wrappedValue = true } } label: {
                            row("Mixing Wells", symbol: "circle.grid.2x1")
                        }
                        .accessibilityHint("Opens the mixing wells")
                        .accessibilityIdentifier("wc-more-item-wells")
                    }
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .listRowBackground(Color.clear)
                if !history.isEmpty {
                    Section {
                        ForEach(history) { control in
                            Button(role: .destructive) { run(control.id) } label: {
                                row(control.label, symbol: control.symbol ?? "trash")
                            }
                            .foregroundStyle(.red)
                            .accessibilityHint("Clears the painting after confirmation")
                            .accessibilityIdentifier("wc-more-item-\(control.id)")
                        }
                    }
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                    .listRowBackground(Color.clear)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .contentMargins(.top, 8, for: .scrollContent)
            .scrollBounceBehavior(.basedOnSize)
            .environment(\.defaultMinListRowHeight, 44)
            .toolbar(.hidden, for: .navigationBar)
        }
        .background(colorScheme == .dark ? AnyShapeStyle(Material.ultraThickMaterial) : AnyShapeStyle(Color.clear))
        .tint(.primary)
        .accessibilityAction(.escape) { finish {} }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-more-popover")
    }

    @ViewBuilder
    private func paintRow(_ control: ControlDescriptor) -> some View {
        switch control.kind {
        case .action:
            Button { run(control.id) } label: { row(control.label, symbol: control.symbol) }
                .disabled(!store.isActionInteractive(control))
                .accessibilityHint("Runs \(control.label)")
                .accessibilityIdentifier("wc-more-item-\(control.id)")
        case .choice:
            NavigationLink {
                choices(control)
            } label: {
                row(control.label, symbol: control.symbol)
            }
            .accessibilityHint("Opens \(control.label) options")
            .accessibilityIdentifier("wc-more-item-\(control.id)")
        case .toggle:
            if control.id == "follow" {
                let isFollow = WatercolorAngleDial.isFollowing(in: store)
                let deg = WatercolorAngleDial.currentAngle(in: store)
                NavigationLink {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            WatercolorAngleDial(store: store, dialSize: 96)
                        }
                        .padding(16)
                    }
                    .scrollContentBackground(.hidden)
                    .navigationTitle("Brush Angle")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar(.visible, for: .navigationBar)
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: control.symbol ?? "location.north.line").frame(width: 24)
                        Text("Brush angle")
                        Spacer(minLength: 0)
                        Text(isFollow ? "Follow" : "\(deg)°")
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("Brush angle")
                .accessibilityValue(isFollow ? "Follow" : "\(deg)°")
                .accessibilityHint("Opens the brush angle dial")
                .accessibilityIdentifier("wc-more-item-\(control.id)")
            } else {
                let on = store.boolValue(for: control)
                Button {
                    finish { Task { await store.invoke(control.id, .bool(!on)) } }
                } label: {
                    row(control.label, symbol: control.symbol, selected: on)
                }
                .accessibilityValue(on ? "On" : "Off")
                .accessibilityHint("Turns \(control.label) on or off")
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("wc-more-item-\(control.id)")
            }
        case .range:
            EmptyView()
        }
    }

    private func row(_ title: String, symbol: String?, selected: Bool = false) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol ?? "circle").frame(width: 24)
            Text(title)
            Spacer(minLength: 0)
            if selected { Image(systemName: "checkmark") }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func choices(_ control: ControlDescriptor) -> some View {
        let current = store.selectedOptionId(for: control)
        return List(store.options(for: control)) { option in
            Button {
                finish { Task { await store.invoke(control.id, .string(option.id)) } }
            } label: {
                HStack {
                    Text(option.label)
                    Spacer(minLength: 0)
                    if option.id == current { Image(systemName: "checkmark") }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityHint(option.isUnavailable ? "Shows notice about additional options in Rapier" : "Chooses \(option.label)")
            .accessibilityAddTraits(option.id == current ? .isSelected : [])
            .accessibilityIdentifier("wc-more-option-\(control.id)-\(option.id)")
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-more-choices-\(control.id)")
        .navigationTitle(control.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
    }

    private func run(_ id: String) {
        finish { Task { await store.invoke(id) } }
    }
}


struct WatercolorSizeWaterPill: View {
    var store: ControlStore
    let color: Color
    var compact = false
    let onTap: () -> Void

    @State private var start: (size: Double, water: Double)?
    @State private var live: (size: Double, water: Double)?
    @State private var suppressTapUntilUptime: TimeInterval = 0
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let size = live?.size ?? fraction("size")
        let water = live?.water ?? fraction("water")
        HStack(spacing: compact ? 4 : 8) {
            ZStack {
                Circle().fill(color.opacity(0.18 + 0.6 * (1 - water)))
                Circle().strokeBorder(color.opacity(0.85), lineWidth: 1.5)
            }
            .frame(width: 8 + (compact ? 12 : 18) * size, height: 8 + (compact ? 12 : 18) * size)
            .frame(width: compact ? 20 : 26, height: compact ? 20 : 26)
            VStack(alignment: .leading, spacing: 0) {
                Text("\(display("size", size))")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .lineLimit(1)
                if live == nil, let strengthLabel = activeStrengthLabel {
                    Text(strengthLabel)
                        .font(.caption2.weight(.medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                } else {
                    HStack(spacing: 2) {
                        Image(systemName: "drop.fill").font(.caption2)
                        Text("\(Int((water * 100).rounded()))")
                            .font(.caption2.weight(.medium).monospacedDigit())
                            .lineLimit(1)
                    }
                    .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                }
            }
            .frame(minWidth: compact ? 38 : 44, maxWidth: dynamicTypeSize.isAccessibilitySize ? 128 : nil, alignment: .leading)
            .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: false)
        }
        .padding(.horizontal, compact ? 4 : 8)
        .padding(.vertical, 4)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .hoverEffect(.highlight)
        .onTapGesture {
            guard live == nil,
                  ProcessInfo.processInfo.systemUptime >= suppressTapUntilUptime else { return }
            onTap()
        }
        .highPriorityGesture(
            DragGesture(minimumDistance: 6)
                .onChanged { value in
                    suppressTapUntilUptime = ProcessInfo.processInfo.systemUptime + 0.08
                    let from = start ?? (fraction("size"), fraction("water"))
                    if start == nil { start = from }
                    let nextSize = min(1, max(0, from.size + Double(value.translation.width) / 220))
                    let nextWater = min(1, max(0, from.water - Double(value.translation.height) / 160))
                    if let old = live, Int(old.size * 100) == Int(nextSize * 100), Int(old.water * 100) == Int(nextWater * 100) { return }
                    live = (nextSize, nextWater)
                    set("size", nextSize)
                    set("water", nextWater)
                }
                .onEnded { _ in
                    suppressTapUntilUptime = ProcessInfo.processInfo.systemUptime + 0.08
                    start = nil
                    live = nil
                }
        )
        .sensoryFeedback(.selection, trigger: live.map { Int($0.size * 10) * 100 + Int($0.water * 10) }) { _, step in step != nil }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Size \(display("size", size)), water \(Int((water * 100).rounded()))")
        .accessibilityHint("Drag sideways for size, up or down for water. Tap for exact values.")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Increase size") { set("size", min(1, size + 0.1)) }
        .accessibilityAction(named: "Decrease size") { set("size", max(0, size - 0.1)) }
        .accessibilityAction(named: "More water") { set("water", min(1, water + 0.1)) }
        .accessibilityAction(named: "Less water") { set("water", max(0, water - 0.1)) }
        .accessibilityShowsLargeContentViewer {
            Label("Size \(display("size", size)), Water \(Int((water * 100).rounded()))", systemImage: "drop.fill")
        }
        .accessibilityIdentifier("wc-size")
    }

    private var activeStrengthLabel: String? {
        guard let control = store.control(id: "strength"),
              let activeId = store.state?.stringValue(for: "strength"),
              !activeId.isEmpty else {
            return nil
        }
        return store.options(for: control).first(where: { $0.id == activeId })?.label
    }

    private func range(_ id: String) -> (control: ControlDescriptor, low: Double, high: Double)? {
        guard let control = store.control(id: id) else { return nil }
        let low = control.min ?? 0, high = control.max ?? 1
        return high > low ? (control, low, high) : nil
    }

    private func fraction(_ id: String) -> Double {
        guard let r = range(id) else { return 0.5 }
        return (store.rangeValue(for: r.control) - r.low) / (r.high - r.low)
    }

    private func display(_ id: String, _ fraction: Double) -> Int {
        guard let r = range(id) else { return 0 }
        return Int((r.low + fraction * (r.high - r.low)).rounded())
    }

    private func set(_ id: String, _ fraction: Double) {
        guard let r = range(id) else { return }
        let step = r.control.step ?? 0.01
        let raw = r.low + fraction * (r.high - r.low)
        let value = (raw / step).rounded() * step
        Task { await store.invoke(id, .number(value)) }
    }
}

struct WatercolorExactValues: View {
    var store: ControlStore
    var onStartFindMix: () -> Void = {}
    var onOpenPalettes: () -> Void = {}
    var onStartResize: () -> Void = {}
    var onImportBrush: () -> Void = {}
    var onImportPicture: () -> Void = {}
    @State private var detent: PresentationDetent = UIDevice.current.userInterfaceIdiom == .pad ? .large : .medium
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private static let primaryRangeIds: Set<String> = ["size"]
    private static let excludedAdvancedRangeIds: Set<String> = ["size", "angle"]
    private static let advancedWaterOrder: [String] = ["water", "load", "flow", "bleed", "edge", "granulation", "dry"]
    private static let advancedWaterRank: [String: Int] = Dictionary(uniqueKeysWithValues: advancedWaterOrder.enumerated().map { ($1, $0) })

    static func primaryRangeControlIds(in store: ControlStore) -> [String] {
        (store.description?.controls ?? [])
            .filter { $0.kind == .range && primaryRangeIds.contains($0.id) }
            .map(\.id)
    }

    static func advancedRangeControls(in store: ControlStore) -> [ControlDescriptor] {
        let items = (store.description?.controls ?? [])
            .filter { $0.kind == .range && !excludedAdvancedRangeIds.contains($0.id) }
        return items.enumerated().sorted { lhs, rhs in
            let lRank = advancedWaterRank[lhs.element.id] ?? advancedWaterOrder.count
            let rRank = advancedWaterRank[rhs.element.id] ?? advancedWaterOrder.count
            return lRank != rRank ? lRank < rRank : lhs.offset < rhs.offset
        }.map(\.element)
    }

    var body: some View {
        let allRanges = (store.description?.controls ?? []).filter { $0.kind == .range }
        let primaryRanges = allRanges.filter { Self.primaryRangeIds.contains($0.id) }
        let advancedRanges = Self.advancedRangeControls(in: store)
        let activeDetents = WatercolorSheetPresentationModifier.detents(
            compactDetents: [.medium, .large],
            idiom: UIDevice.current.userInterfaceIdiom,
            horizontalSizeClass: horizontalSizeClass,
            isAccessibilitySize: dynamicTypeSize.isAccessibilitySize
        )
        let detentSelection = Binding<PresentationDetent>(
            get: { activeDetents.contains(detent) ? detent : .large },
            set: { next in detent = activeDetents.contains(next) ? next : .large }
        )

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let strength = store.control(id: "strength") {
                        let options = store.options(for: strength)
                        let currentStrength = store.state?.stringValue(for: "strength") ?? ""
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Water")
                                .font(.subheadline.weight(.medium))
                            HStack(spacing: 8) {
                                ForEach(options) { option in
                                    let chosen = currentStrength == option.id
                                    let opacity = presetOpacity(for: option.id)
                                    Button {
                                        Task { await store.invoke(strength.id, .string(option.id)) }
                                    } label: {
                                        VStack(spacing: 4) {
                                            Circle()
                                                .fill(Color.accentColor.opacity(opacity))
                                                .overlay(
                                                    Circle().strokeBorder(
                                                        chosen ? Color.accentColor : Color.primary.opacity(0.22),
                                                        lineWidth: chosen ? 1.75 : 1
                                                    )
                                                )
                                                .frame(width: 14, height: 14)
                                            Text(option.label)
                                                .font(.subheadline.weight(chosen ? .semibold : .regular))
                                                .lineLimit(1)
                                                .minimumScaleFactor(0.85)
                                        }
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 10)
                                        .background(
                                            chosen ? Color.accentColor.opacity(0.16) : Color.primary.opacity(0.05),
                                            in: .rect(cornerRadius: 14)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 14)
                                                .strokeBorder(chosen ? Color.accentColor.opacity(0.65) : .clear, lineWidth: 1.25)
                                        )
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .hoverEffect(.highlight)
                                    .accessibilityLabel(option.label)
                                    .accessibilityHint("Sets water strength to \(option.label)")
                                    .accessibilityAddTraits(chosen ? .isSelected : [])
                                    .accessibilityIdentifier("wc-strength-\(option.id)")
                                }
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("wc-exact-strength")
                        }
                    }

                    ForEach(primaryRanges) { control in
                        let low = control.min ?? 0, high = max(control.max ?? 1, low + 0.0001)
                        WatercolorSliderRow(
                            title: control.label,
                            value: Binding(
                                get: { store.rangeValue(for: control) },
                                set: { value in Task { await store.invoke(control.id, .number(value)) } }
                            ),
                            in: low...high,
                            step: control.step ?? 0.01,
                            readout: shown(control),
                            accessibilityIdentifier: "wc-exact-\(control.id)"
                        )
                    }

                    if store.control(id: "angle") != nil || store.control(id: "follow") != nil {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Brush angle")
                                .font(.subheadline.weight(.medium))
                            WatercolorAngleDial(store: store)
                        }
                    }

                    Divider()

                    WatercolorAdvancedSection(
                        store: store,
                        washRanges: advancedRanges,
                        formatRangeValue: shown,
                        onStartFindMix: onStartFindMix,
                        onOpenPalettes: onOpenPalettes,
                        onStartResize: onStartResize,
                        onImportBrush: onImportBrush,
                        onImportPicture: onImportPicture,
                        onExpandedChange: { open in if open { detent = .large } }
                    )
                }
                .padding(.horizontal, 22)
                .padding(.top, 16)
                .padding(.bottom, 24)
            }
            .contentMargins(.bottom, 16, for: .scrollContent)
            .clipped()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-exact")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes exact values")
                        .accessibilityIdentifier("wc-exact-close")
                }
            }
            .toolbar((verticalSizeClass == .compact || activeDetents.count == 1) ? .visible : .hidden, for: .navigationBar)
        }
        .presentationDetents(activeDetents, selection: detentSelection)
        .presentationSizing(.form)
        .watercolorPresentationSurface()
    }

    private func presetOpacity(for id: String) -> Double {
        switch id {
        case "tea": return 0.22
        case "milk": return 0.45
        case "cream": return 0.72
        case "butter": return 0.96
        default: return 0.55
        }
    }

    static func formattedRange(_ value: Double, max: Double?, unit rawUnit: String?) -> String {
        let raw = rawUnit ?? ""
        let unit = raw == "deg" ? "°" : (raw.isEmpty ? "" : " " + raw)
        if (max ?? 1) <= 1 { return "\(Int((value * 100).rounded()))" + unit }
        return "\(Int(value.rounded()))" + unit
    }

    private func shown(_ control: ControlDescriptor) -> String {
        Self.formattedRange(store.rangeValue(for: control), max: control.max, unit: control.unit)
    }
}

struct WatercolorMoreInRapier: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        Text(ControlStore.moreInRapierMessage)
            .font(.footnote.weight(.medium))
            .foregroundStyle(.primary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .capsule)
            .padding(.horizontal, 12)
            .allowsHitTesting(false)
            .accessibilityIdentifier("wc-more-in-rapier")
    }
}

private struct WatercolorWellsSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let activeDetents = WatercolorSheetPresentationModifier.detents(
            compactDetents: [.medium, .large],
            idiom: UIDevice.current.userInterfaceIdiom,
            horizontalSizeClass: horizontalSizeClass,
            isAccessibilitySize: dynamicTypeSize.isAccessibilitySize
        )
        NavigationStack {
            ScrollView {
                WatercolorWells(store: store, columnCount: 3)
                    .frame(maxWidth: 300)
                    .padding(20)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes mixing wells")
                        .accessibilityIdentifier("wc-wells-close")
                }
            }
            .toolbar((verticalSizeClass == .compact || activeDetents.count == 1) ? .visible : .hidden, for: .navigationBar)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-wells-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
    }
}

struct WatercolorWells: View {
    var store: ControlStore
    var columnCount: Int? = nil
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private var wells: [String] {
        let raw = (store.state?.stringValue(for: "wells") ?? "").split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        return (0..<6).map { $0 < raw.count ? raw[$0] : "" }
    }

    var body: some View {
        let label = store.control(id: "well")?.label ?? "Mixing well"
        let low = verticalSizeClass == .compact
        let column = GridItem(.flexible(), spacing: 14)
        VStack(alignment: .leading, spacing: 16) {
            Text("Wells")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: Array(repeating: column, count: columnCount ?? (low ? 3 : 2)), spacing: 14) {
                ForEach(0..<6, id: \.self) { index in
                    let empty = wells[index].isEmpty
                    WatercolorWell(hex: empty ? nil : wells[index])
                        .contentShape(Circle())
                        .hoverEffect(.highlight)
                        .onTapGesture { use(empty ? "add:\(index)" : "load:\(index)") }
                        .dropDestination(for: String.self) { ids, _ in
                            guard let id = ids.first, !id.contains(":") else { return false }
                            use("add:\(index):\(id)")
                            return true
                        }
                        .contextMenu {
                            Button("Add Brush Color", systemImage: "plus") { use("add:\(index)") }
                            if !empty {
                                Button("Paint with This", systemImage: "paintbrush.pointed") { use("load:\(index)") }
                                Button("Rinse", systemImage: "drop", role: .destructive) { use("rinse:\(index)") }
                            }
                        }
                        .accessibilityLabel(empty ? "Empty \(label) \(index + 1)" : "\(label) \(index + 1)")
                        .accessibilityHint(empty ? "Adds the brush color" : "Paints with this mix")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction(named: "Add Brush Color") { use("add:\(index)") }
                        .accessibilityAction(named: "Rinse") {
                            if !empty { use("rinse:\(index)") }
                        }
                        .accessibilityIdentifier("wc-well-\(index)")
                }
            }
            if !low {
                HStack {
                    Spacer(minLength: 0)
                    WatercolorInfoButton(about: label, text: "Drop a color in to mix. Tap a mix to paint with it.",
                                         identifier: "wc-wells-info")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-wells")
    }

    private func use(_ value: String) {
        Task { await store.invoke("well", .string(value)) }
    }
}

struct WatercolorWell: View {
    let hex: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Circle()
                .fill(RadialGradient(colors: [Color(white: 0.99), Color(white: 0.9)], center: .init(x: 0.4, y: 0.35),
                                     startRadius: 2, endRadius: 52))
                .shadow(color: .black.opacity(0.12), radius: 6, y: 3)
            Circle()
                .stroke(Color.black.opacity(0.06), lineWidth: 6)
                .blur(radius: 3)
                .padding(4)
                .clipShape(Circle())
            if let hex {
                Circle()
                    .fill(NativeSwatchColor.color(fromHex: hex).gradient)
                    .padding(13)
                    .overlay(Circle().fill(.white.opacity(0.35)).frame(width: 12, height: 7).offset(x: -10, y: -12).blur(radius: 1.5))
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale.combined(with: .opacity))
            } else {
                Image(systemName: "plus").font(.system(size: 14, weight: .medium)).foregroundStyle(Color.black.opacity(0.28))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .animation(reduceMotion ? Animation.easeOut(duration: 0.2) : Animation.spring(duration: 0.4, bounce: 0.3), value: hex)
    }
}


struct WatercolorPaintRing: View {
    var store: ControlStore
    let recent: [String]
    let onBrushes: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private let radius: CGFloat = 78
    static let reach: CGFloat = 108

    static func orderedColors(open: [ControlOptionDescriptor], recent: [String]) -> [ControlOptionDescriptor] {
        let chosen = recent.compactMap { id in open.first { $0.id == id } }
        let others = open.filter { option in !chosen.contains { $0.id == option.id } }
        return Array((chosen + others).prefix(5))
    }

    var body: some View {
        let pigmentControl = store.control(id: "pigment")
        let activePigment = pigmentControl.map { store.selectedOptionId(for: $0) } ?? ""
        let pigments = pigmentControl.map { store.options(for: $0) } ?? []
        let open = pigments.filter { !$0.isUnavailable }
        let colors = Self.orderedColors(open: open, recent: recent)
        let count = colors.count + 2
        let waterPercent = waterShown
        let undoEnabled = store.control(id: "undo").map { store.isActionInteractive($0) } ?? (store.state?.canUndo == true)
        GlassEffectContainer(spacing: 8) {
            ZStack {
                ForEach(Array(colors.enumerated()), id: \.element.id) { index, option in
                    let isSelected = option.id == activePigment
                    Button {
                        Task { await store.invoke("pigment", .string(option.id)) }
                        store.ringAnchor = nil
                    } label: {
                        Circle().fill(NativeSwatchColor.color(fromHex: option.swatch?.srgb))
                            .frame(width: 30, height: 30)
                            .overlay(Circle().strokeBorder(Color.primary, lineWidth: isSelected ? 2 : 0))
                            .frame(width: 46, height: 46)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: true), in: .circle)
                    .offset(offset(index, of: count))
                    .accessibilityLabel(option.label)
                    .accessibilityHint("Paints with \(option.label)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
                ringButton("paintbrush.pointed", index: colors.count, of: count, label: store.control(id: "brush")?.label ?? "Brush", hint: "Opens the brush tray", enabled: true) {
                    onBrushes()
                    store.ringAnchor = nil
                }
                ringButton("arrow.uturn.backward", index: colors.count + 1, of: count, label: store.control(id: "undo")?.label ?? "Undo", hint: "Undoes the last stroke", enabled: undoEnabled) {
                    Task { await store.invoke("undo") }
                }
                Button {
                    store.ringAnchor = nil
                } label: {
                    VStack(spacing: 2) {
                        Image(systemName: "drop.fill").font(.caption)
                        Text("\(waterPercent)").font(.caption2.weight(.semibold).monospacedDigit())
                    }
                    .foregroundStyle(.primary)
                    .frame(width: 50, height: 50)
                    .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: true), in: .circle)
                .accessibilityLabel("Water \(waterPercent)")
                .accessibilityHint("Closes the paint ring")
                .accessibilityIdentifier("wc-ring-dismiss")
            }
        }
        .frame(width: radius * 2 + 60, height: radius * 2 + 60)
        .sensoryFeedback(.impact(weight: .light), trigger: store.ringAnchor)
        .accessibilityAction(.escape) { store.ringAnchor = nil }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-ring")
    }

    private var waterShown: Int {
        guard let water = store.control(id: "water") else { return 0 }
        let low = water.min ?? 0, high = max(water.max ?? 1, low + 0.0001)
        return Int(((store.rangeValue(for: water) - low) / (high - low) * 100).rounded())
    }

    private func offset(_ index: Int, of count: Int) -> CGSize {
        let angle = -Double.pi / 2 + Double(index) / Double(max(count, 1)) * 2 * .pi
        return CGSize(width: cos(angle) * radius, height: sin(angle) * radius)
    }

    private func ringButton(_ symbol: String, index: Int, of count: Int, label: String, hint: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .medium))
                .opacity(enabled ? 1.0 : 0.38)
                .frame(width: 46, height: 46)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .foregroundStyle(.primary)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, interactive: enabled), in: .circle)
        .offset(offset(index, of: count))
        .accessibilityLabel(label)
        .accessibilityHint(hint)
    }
}
