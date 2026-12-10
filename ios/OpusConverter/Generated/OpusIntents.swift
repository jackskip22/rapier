// Generated from apps/opus-converter/controls.mjs by apps/opus-converter/ios-intents.mjs. Do not edit by hand.
import AppIntents
import Foundation
import UniformTypeIdentifiers

enum OpusFormatChoice: String, AppEnum, CaseIterable, Sendable {
    case opus = "opus"
    case mp3 = "mp3"
    case wav = "wav"
    case flac = "flac"
    case m4a = "m4a"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Output Format")
    }

    static var caseDisplayRepresentations: [OpusFormatChoice: DisplayRepresentation] {
        [
            .opus: DisplayRepresentation(title: "Opus"),
            .mp3: DisplayRepresentation(title: "MP3"),
            .wav: DisplayRepresentation(title: "WAV"),
            .flac: DisplayRepresentation(title: "FLAC"),
            .m4a: DisplayRepresentation(title: "AAC / M4A"),
        ]
    }
}

enum OpusChannelChoice: String, AppEnum, CaseIterable, Sendable {
    case mono = "1"
    case stereo = "2"

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Channels")
    }

    static var caseDisplayRepresentations: [OpusChannelChoice: DisplayRepresentation] {
        [
            .mono: DisplayRepresentation(title: "Mono"),
            .stereo: DisplayRepresentation(title: "Stereo"),
        ]
    }
}

struct ConvertToOpusIntent: AppIntent {
    static let title: LocalizedStringResource = "Convert to Opus"
    static let description = IntentDescription("Convert an audio or video file to Opus.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Speech Compression", default: false)
    var speechCompression: Bool

    init() {}
    init(file: IntentFile, speechCompression: Bool = false) {
        self.file = file
        self.speechCompression = speechCompression
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: "opus",
            speech: speechCompression,
            channels: nil
        )
        return .result(value: converted)
    }
}

struct ConvertToMP3Intent: AppIntent {
    static let title: LocalizedStringResource = "Convert to MP3"
    static let description = IntentDescription("Convert an audio or video file to MP3.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Channels")
    var channels: OpusChannelChoice?

    init() {}
    init(file: IntentFile, channels: OpusChannelChoice? = nil) {
        self.file = file
        self.channels = channels
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: "mp3",
            speech: false,
            channels: channels?.rawValue
        )
        return .result(value: converted)
    }
}

struct ConvertToWAVIntent: AppIntent {
    static let title: LocalizedStringResource = "Convert to WAV"
    static let description = IntentDescription("Convert an audio or video file to WAV.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Channels")
    var channels: OpusChannelChoice?

    init() {}
    init(file: IntentFile, channels: OpusChannelChoice? = nil) {
        self.file = file
        self.channels = channels
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: "wav",
            speech: false,
            channels: channels?.rawValue
        )
        return .result(value: converted)
    }
}

struct ConvertToFLACIntent: AppIntent {
    static let title: LocalizedStringResource = "Convert to FLAC"
    static let description = IntentDescription("Convert an audio or video file to FLAC.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Channels")
    var channels: OpusChannelChoice?

    init() {}
    init(file: IntentFile, channels: OpusChannelChoice? = nil) {
        self.file = file
        self.channels = channels
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: "flac",
            speech: false,
            channels: channels?.rawValue
        )
        return .result(value: converted)
    }
}

struct ConvertToM4AIntent: AppIntent {
    static let title: LocalizedStringResource = "Convert to AAC / M4A"
    static let description = IntentDescription("Convert an audio or video file to AAC / M4A.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Channels")
    var channels: OpusChannelChoice?

    init() {}
    init(file: IntentFile, channels: OpusChannelChoice? = nil) {
        self.file = file
        self.channels = channels
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: "m4a",
            speech: false,
            channels: channels?.rawValue
        )
        return .result(value: converted)
    }
}

struct ConvertToFormatIntent: AppIntent {
    static let title: LocalizedStringResource = "Convert Audio Format"
    static let description = IntentDescription("Convert an audio or video file to another audio format.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Audio or Video File", supportedContentTypes: [.audio, .movie])
    var file: IntentFile

    @Parameter(title: "Format", default: .opus)
    var format: OpusFormatChoice

    @Parameter(title: "Channels")
    var channels: OpusChannelChoice?

    init() {}
    init(file: IntentFile, format: OpusFormatChoice = .opus, channels: OpusChannelChoice? = nil) {
        self.file = file
        self.format = format
        self.channels = channels
    }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let converted = try await OpusIntentDispatcher.shared.convertFile(
            file,
            format: format.rawValue,
            speech: false,
            channels: channels?.rawValue
        )
        return .result(value: converted)
    }
}

struct OpusShortcutsProvider: AppShortcutsProvider {
    @AppShortcutsBuilder
    static var appShortcuts: [AppShortcut] {
            AppShortcut(
                intent: ConvertToOpusIntent(),
                phrases: [
                    "Convert to Opus in \(.applicationName)",
                    "Extract Opus audio in \(.applicationName)",
                ],
                shortTitle: "Convert to Opus",
                systemImageName: "waveform.circle.fill"
            )
            AppShortcut(
                intent: ConvertToFormatIntent(),
                phrases: [
                    "Convert to \(\.$format) in \(.applicationName)",
                    "Convert audio to \(\.$format) in \(.applicationName)",
                ],
                shortTitle: "Convert Audio",
                systemImageName: "slider.horizontal.3"
            )
    }
}
