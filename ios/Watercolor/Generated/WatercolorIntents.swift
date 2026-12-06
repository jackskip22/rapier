// SPDX-License-Identifier: AGPL-3.0-only
// Generated from repo/agent/controls.mjs by repo/tools/ios-intents.mjs. Do not edit by hand.
import AppIntents
import Foundation

enum WatercolorDrawToolChoice: String, AppEnum, CaseIterable, Sendable {
    case water = "water"
    case paint = "paint"
    case brush = "brush"
    case shape = "shape"
    case text = "text"
    case select = "select"
    case erase = "erase"
    case image = "image"
    case effects = "effects"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Canvas tool")
    }

    static var caseDisplayRepresentations: [WatercolorDrawToolChoice: DisplayRepresentation] {
        [
            .water: DisplayRepresentation(title: "Watercolor"),
            .paint: DisplayRepresentation(title: "Brushes"),
            .brush: DisplayRepresentation(title: "Pen"),
            .shape: DisplayRepresentation(title: "Shape"),
            .text: DisplayRepresentation(title: "Text"),
            .select: DisplayRepresentation(title: "Select"),
            .erase: DisplayRepresentation(title: "Eraser"),
            .image: DisplayRepresentation(title: "Image"),
            .effects: DisplayRepresentation(title: "Effects"),
        ]
    }
}

struct ChooseDrawToolIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Canvas Tool"
    static var description = IntentDescription("Choose Canvas Tool in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Canvas Tool")
    var tool: WatercolorDrawToolChoice

    init() {}
    init(tool: WatercolorDrawToolChoice) {
        self.tool = tool
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "drawTool", value: .string(tool.rawValue))
        return .result()
    }
}

enum WatercolorPigmentChoice: String, AppEnum, CaseIterable, Sendable {
    case ultramarine = "ultramarine"
    case sapGreen = "sap-green"
    case dioxazineViolet = "dioxazine-violet"
    case pyrrolScarlet = "pyrrol-scarlet"
    case phthaloTurquoise = "phthalo-turquoise"
    case hansaYellow = "hansa-yellow"
    case newGamboge = "new-gamboge"
    case alizarinCrimson = "alizarin-crimson"
    case quinacridoneMagenta = "quinacridone-magenta"
    case cerulean = "cerulean"
    case phthaloGreen = "phthalo-green"
    case peryleneGreen = "perylene-green"
    case yellowOchre = "yellow-ochre"
    case burntSienna = "burnt-sienna"
    case burntUmber = "burnt-umber"
    case davysGray = "davys-gray"
    case lampBlack = "lamp-black"
    case whiteGouache = "white-gouache"
    case lunarBlack = "lunar-black"
    case pottersPink = "potters-pink"
    case iridescentMoonstone = "iridescent-moonstone"
    case iridescentSapphire = "iridescent-sapphire"
    case iridescentGold = "iridescent-gold"
    case iridescentCopper = "iridescent-copper"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Color")
    }

    static var caseDisplayRepresentations: [WatercolorPigmentChoice: DisplayRepresentation] {
        [
            .ultramarine: DisplayRepresentation(title: "French Ultramarine"),
            .sapGreen: DisplayRepresentation(title: "Sap Green"),
            .dioxazineViolet: DisplayRepresentation(title: "Dioxazine Violet"),
            .pyrrolScarlet: DisplayRepresentation(title: "Pyrrol Scarlet"),
            .phthaloTurquoise: DisplayRepresentation(title: "Phthalo Turquoise"),
            .hansaYellow: DisplayRepresentation(title: "Hansa Yellow Light"),
            .newGamboge: DisplayRepresentation(title: "New Gamboge"),
            .alizarinCrimson: DisplayRepresentation(title: "Permanent Alizarin Crimson"),
            .quinacridoneMagenta: DisplayRepresentation(title: "Quinacridone Magenta"),
            .cerulean: DisplayRepresentation(title: "Cerulean Blue"),
            .phthaloGreen: DisplayRepresentation(title: "Phthalo Green"),
            .peryleneGreen: DisplayRepresentation(title: "Perylene Green"),
            .yellowOchre: DisplayRepresentation(title: "Yellow Ochre"),
            .burntSienna: DisplayRepresentation(title: "Burnt Sienna"),
            .burntUmber: DisplayRepresentation(title: "Burnt Umber"),
            .davysGray: DisplayRepresentation(title: "Davy's Gray"),
            .lampBlack: DisplayRepresentation(title: "Lamp Black"),
            .whiteGouache: DisplayRepresentation(title: "White Gouache"),
            .lunarBlack: DisplayRepresentation(title: "Lunar Black"),
            .pottersPink: DisplayRepresentation(title: "Potter's Pink"),
            .iridescentMoonstone: DisplayRepresentation(title: "Iridescent Moonstone"),
            .iridescentSapphire: DisplayRepresentation(title: "Iridescent Sapphire"),
            .iridescentGold: DisplayRepresentation(title: "Iridescent Gold"),
            .iridescentCopper: DisplayRepresentation(title: "Iridescent Copper"),
        ]
    }
}

struct ChooseColorIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Color"
    static var description = IntentDescription("Choose Color in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Color")
    var color: WatercolorPigmentChoice

    init() {}
    init(color: WatercolorPigmentChoice) {
        self.color = color
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "pigment", value: .string(color.rawValue))
        return .result()
    }
}

enum WatercolorBrushChoice: String, AppEnum, CaseIterable, Sendable {
    case round = "water/round"
    case rigger = "water/rigger"
    case filbert = "water/filbert"
    case mop = "water/mop"
    case spatter = "water/spatter"
    case detail = "water/detail"
    case flat = "water/flat"
    case hake = "water/hake"
    case dry = "water/dry"
    case fan = "water/fan"
    case sponge = "water/sponge"
    case sumi = "water/sumi"
    case dagger = "water/dagger"
    case stipple = "water/stipple"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Brush")
    }

    static var caseDisplayRepresentations: [WatercolorBrushChoice: DisplayRepresentation] {
        [
            .round: DisplayRepresentation(title: "Round"),
            .rigger: DisplayRepresentation(title: "Rigger"),
            .filbert: DisplayRepresentation(title: "Filbert"),
            .mop: DisplayRepresentation(title: "Mop"),
            .spatter: DisplayRepresentation(title: "Spatter"),
            .detail: DisplayRepresentation(title: "Detail"),
            .flat: DisplayRepresentation(title: "Flat"),
            .hake: DisplayRepresentation(title: "Hake"),
            .dry: DisplayRepresentation(title: "Dry Brush"),
            .fan: DisplayRepresentation(title: "Fan"),
            .sponge: DisplayRepresentation(title: "Sponge"),
            .sumi: DisplayRepresentation(title: "Sumi"),
            .dagger: DisplayRepresentation(title: "Dagger"),
            .stipple: DisplayRepresentation(title: "Stipple"),
        ]
    }
}

struct ChooseBrushIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Brush"
    static var description = IntentDescription("Choose Brush in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Brush")
    var brush: WatercolorBrushChoice

    init() {}
    init(brush: WatercolorBrushChoice) {
        self.brush = brush
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "brush", value: .string(brush.rawValue))
        return .result()
    }
}

enum WatercolorPaperChoice: String, AppEnum, CaseIterable, Sendable {
    case coldPress = "cold-press"
    case hotPress = "hot-press"
    case rough = "rough"
    case cotton = "cotton"
    case washi = "washi"
    case laid = "laid"
    case canvas = "canvas"
    case toned = "toned"
    case kraft = "kraft"
    case student = "student"
    case plateHotPress = "plate-hot-press"
    case roughRag = "rough-rag"
    case tonedGrey = "toned-grey"
    case handmadeRag = "handmade-rag"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Paper")
    }

    static var caseDisplayRepresentations: [WatercolorPaperChoice: DisplayRepresentation] {
        [
            .coldPress: DisplayRepresentation(title: "Cold Press"),
            .hotPress: DisplayRepresentation(title: "Hot Press"),
            .rough: DisplayRepresentation(title: "Rough"),
            .cotton: DisplayRepresentation(title: "Khadi"),
            .washi: DisplayRepresentation(title: "Washi"),
            .laid: DisplayRepresentation(title: "Laid"),
            .canvas: DisplayRepresentation(title: "Canvas"),
            .toned: DisplayRepresentation(title: "Toned Sand"),
            .kraft: DisplayRepresentation(title: "Kraft"),
            .student: DisplayRepresentation(title: "Student"),
            .plateHotPress: DisplayRepresentation(title: "Plate Hot Press"),
            .roughRag: DisplayRepresentation(title: "Rough Cotton Rag"),
            .tonedGrey: DisplayRepresentation(title: "Toned Gray"),
            .handmadeRag: DisplayRepresentation(title: "Handmade Rag"),
        ]
    }
}

struct ChoosePaperIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Paper"
    static var description = IntentDescription("Choose Paper in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Paper")
    var paper: WatercolorPaperChoice

    init() {}
    init(paper: WatercolorPaperChoice) {
        self.paper = paper
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "paper", value: .string(paper.rawValue))
        return .result()
    }
}

enum WatercolorStrengthChoice: String, AppEnum, CaseIterable, Sendable {
    case tea = "tea"
    case milk = "milk"
    case cream = "cream"
    case butter = "butter"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Strength")
    }

    static var caseDisplayRepresentations: [WatercolorStrengthChoice: DisplayRepresentation] {
        [
            .tea: DisplayRepresentation(title: "Tea"),
            .milk: DisplayRepresentation(title: "Milk"),
            .cream: DisplayRepresentation(title: "Cream"),
            .butter: DisplayRepresentation(title: "Butter"),
        ]
    }
}

struct ChooseStrengthIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Strength"
    static var description = IntentDescription("Choose Strength in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Strength")
    var strength: WatercolorStrengthChoice

    init() {}
    init(strength: WatercolorStrengthChoice) {
        self.strength = strength
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "strength", value: .string(strength.rawValue))
        return .result()
    }
}

enum WatercolorToolChoice: String, AppEnum, CaseIterable, Sendable {
    case brush = "brush"
    case water = "water"
    case lift = "lift"
    case pen = "pen"
    case fill = "fill"
    case trace = "trace"
    case text = "text"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Tool")
    }

    static var caseDisplayRepresentations: [WatercolorToolChoice: DisplayRepresentation] {
        [
            .brush: DisplayRepresentation(title: "Brush"),
            .water: DisplayRepresentation(title: "Water"),
            .lift: DisplayRepresentation(title: "Lift"),
            .pen: DisplayRepresentation(title: "Pen"),
            .fill: DisplayRepresentation(title: "Fill"),
            .trace: DisplayRepresentation(title: "Trace"),
            .text: DisplayRepresentation(title: "Text"),
        ]
    }
}

struct ChooseToolIntent: AppIntent {
    static var title: LocalizedStringResource = "Choose Tool"
    static var description = IntentDescription("Choose Tool in Watercolor.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Tool")
    var tool: WatercolorToolChoice

    init() {}
    init(tool: WatercolorToolChoice) {
        self.tool = tool
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "tool", value: .string(tool.rawValue))
        return .result()
    }
}

struct SetPaintingLayerIntent: AppIntent {
    static var title: LocalizedStringResource = "Set Layer"
    static var description = IntentDescription("Set Layer in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "set", value: nil)
        return .result()
    }
}

struct UndoPaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Undo"
    static var description = IntentDescription("Undo in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "undo", value: nil)
        return .result()
    }
}

struct RedoPaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Redo"
    static var description = IntentDescription("Redo in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "redo", value: nil)
        return .result()
    }
}

struct ClearPaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Clear Painting"
    static var description = IntentDescription("Clear Painting in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "clear", value: nil)
        return .result()
    }
}

struct NewPaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "New Painting"
    static var description = IntentDescription("New Painting in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "new", value: nil)
        return .result()
    }
}

struct OpenPaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Open Painting"
    static var description = IntentDescription("Open Painting in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "open", value: nil)
        return .result()
    }
}

struct SavePaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Save Painting"
    static var description = IntentDescription("Save Painting in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "save", value: nil)
        return .result()
    }
}

struct SharePaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Share Painting"
    static var description = IntentDescription("Share Painting in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "share", value: nil)
        return .result()
    }
}

struct TimelapsePaintingIntent: AppIntent {
    static var title: LocalizedStringResource = "Make Time-lapse"
    static var description = IntentDescription("Make Time-lapse in Watercolor.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WatercolorIntentDispatcher.shared.performControl(id: "timelapse", value: nil)
        return .result()
    }
}

struct WatercolorShortcutsProvider: AppShortcutsProvider {
    @AppShortcutsBuilder
    static var appShortcuts: [AppShortcut] {
            AppShortcut(
                intent: UndoPaintingIntent(),
                phrases: ["Undo in \(.applicationName)", "Undo stroke in \(.applicationName)"],
                shortTitle: "Undo",
                systemImageName: "arrow.uturn.backward"
            )
            AppShortcut(
                intent: SavePaintingIntent(),
                phrases: ["Save painting in \(.applicationName)", "Save in \(.applicationName)"],
                shortTitle: "Save Painting",
                systemImageName: "square.and.arrow.down"
            )
            AppShortcut(
                intent: SharePaintingIntent(),
                phrases: ["Share painting in \(.applicationName)", "Share in \(.applicationName)"],
                shortTitle: "Share Painting",
                systemImageName: "square.and.arrow.up"
            )
            AppShortcut(
                intent: ChooseColorIntent(),
                phrases: ["Choose \(\.$color) in \(.applicationName)", "Paint with \(\.$color) in \(.applicationName)"],
                shortTitle: "Choose Color",
                systemImageName: "paintpalette"
            )
            AppShortcut(
                intent: ChooseBrushIntent(),
                phrases: ["Choose \(\.$brush) in \(.applicationName)", "Paint with \(\.$brush) in \(.applicationName)"],
                shortTitle: "Choose Brush",
                systemImageName: "paintbrush.pointed"
            )
    }
}
