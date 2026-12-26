import SwiftUI

struct OpusRootContainerView: View {
    @Bindable var store: ControlStore
    let appVersion: String
    let mplNoticeText: String
    let thirdPartyNoticesText: String
    var diagnosticsStore: OpusDiagnosticsStore = .shared

    private enum Screen { case start, file, converting, done }

    @Environment(\.scenePhase) private var scenePhase

    private var screen: Screen {
        !store.hasLoadedMedia ? .start : store.isConverting ? .converting : showsResult ? .done : .file
    }

    var body: some View {
        Group {
            switch screen {
            case .start: OpusStartScreen(store: store)
            case .file: OpusFileScreen(store: store)
            case .converting: OpusConvertingScreen(store: store)
            case .done: OpusDoneScreen(store: store)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .transition(.opacity)
        .overlay(alignment: .top) { corners }
        .background(Color.black.ignoresSafeArea())
        .overlay {
            if store.isDropTargeted {
                Text("Drop to Open")
                    .font(.title2.weight(.semibold))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .glassEffect(.regular, in: .rect(cornerRadius: 32))
                    .padding(12)
                    .allowsHitTesting(false)
                    .accessibilityIdentifier("opus.dropOverlay")
            }
        }
        .animation(OpusTheme.fade, value: screen)
        .animation(OpusTheme.fade, value: store.isDropTargeted)
        .sheet(item: $store.activeSheet) { sheet in
            switch sheet {
            case .outputSettings:
                OpusSettingsSheet(store: store, about: OpusAboutSheet(
                    appVersion: appVersion, mplNoticeText: mplNoticeText,
                    thirdPartyNoticesText: thirdPartyNoticesText, diagnosticsStore: diagnosticsStore))
            case .details: OpusMetadataSheet(store: store)
            case .trim: OpusTrimSheet(store: store)
            }
        }
        .sensoryFeedback(trigger: store.hasCompletedOutput) { _, done in done ? .success : nil }
        .sensoryFeedback(trigger: store.exportSuccessCounter) { _, _ in .success }
        .sensoryFeedback(trigger: store.effectiveStatusIsError) { _, failed in failed ? .error : nil }
        .onChange(of: scenePhase) { _, phase in
            store.noteScenePhaseChanged(isActive: phase == .active)
            if phase != .active && !store.isConverting && (store.boolValue(for: "trim.play") || (store.state.scanDirection ?? 0) != 0) {
                store.trigger("trim.play", value: .bool(false))
            }
        }
        .tint(.primary)
        .preferredColorScheme(.dark)
    }

    private var showsResult: Bool { store.hasCompletedOutput && !store.convertsAgain }

    private var corners: some View {
        HStack {
            if showsResult && store.hasSource { OpusIcon("chevron.backward", "Back", id: "opus.back") { store.convertsAgain = true }.modifier(OpusCornerGlass()) }
            Spacer()
            if !store.hasLoadedMedia {
                OpusIcon("slider.horizontal.3", "Settings", id: "opus.settingsLink") { store.activeSheet = .outputSettings }
                    .disabled(store.isBusy || store.isPreparingImport)
                    .modifier(OpusCornerGlass())
            } else if store.hasCompletedOutput && store.convertsAgain {
                OpusIcon("chevron.forward", "Result", id: "opus.forward") { store.convertsAgain = false }.modifier(OpusCornerGlass())
            }
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
    }
}

private struct OpusCornerGlass: ViewModifier {
    func body(content: Content) -> some View {
        content.glassEffect(.clear.interactive(), in: .circle)
    }
}
