// SPDX-License-Identifier: MIT
import SwiftUI
import UIKit

enum JXLFeedbackKind: String, CaseIterable, Identifiable, Sendable {
    case bug, idea, other
    var id: String { rawValue }
    var title: String {
        switch self {
        case .bug: return String(localized: "Problem")
        case .idea: return String(localized: "Idea")
        case .other: return String(localized: "Other")
        }
    }
}

enum JXLFeedbackError: Error, Equatable, Sendable {
    case empty
    case tooLong
    case tooLarge
}

struct JXLFeedbackReport: Sendable {
    static let note = String(localized: "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22")
    static let githubAddress = "https://github.com/jackskip22"
    static var attributedNote: AttributedString {
        var text = AttributedString(note)
        if let range = text.range(of: "github.com/jackskip22"),
           let url = URL(string: githubAddress) {
            text[range].link = url
            text[range].underlineStyle = .single
        }
        return text
    }
    static let source = "jpegxl-ios"
    static let page = "https://rapier.website/feedback#r="
    static let messageLimit = 1600
    static let byteLimit = 3000
    static let jsonLimit = 3800
    static let versionLimit = 40

    let kind: JXLFeedbackKind
    let message: String
    let version: String
    let id: String

    init(kind: JXLFeedbackKind, message: String, version: String? = nil, id: String = JXLFeedbackReport.newID()) {
        self.kind = kind
        self.message = JXLFeedbackReport.trimmed(message)
        self.version = JXLFeedbackReport.cleanVersion(version ?? JXLFeedbackReport.appVersion)
        self.id = id
    }

    static func newID() -> String { UUID().uuidString.lowercased() }

    static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    static var appVersion: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? ""
    }

    static func cleanVersion(_ raw: String) -> String {
        var kept = String.UnicodeScalarView()
        for scalar in raw.unicodeScalars where scalar.isASCII && (CharacterSet.alphanumerics.contains(scalar) || scalar == "." || scalar == "-") {
            if kept.count >= versionLimit { break }
            kept.append(scalar)
        }
        let text = String(kept)
        return text.isEmpty ? "0" : text
    }

    static func isAcceptable(_ message: String) -> Bool {
        let text = trimmed(message)
        return !text.isEmpty && text.utf16.count <= messageLimit && text.utf8.count <= byteLimit
    }

    private struct Body: Encodable {
        let kind: String
        let message: String
        let version: String
        let source: String
        let id: String
    }

    func json() throws -> Data {
        guard !message.isEmpty else { throw JXLFeedbackError.empty }
        guard message.utf16.count <= Self.messageLimit, message.utf8.count <= Self.byteLimit else { throw JXLFeedbackError.tooLong }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        let data = try encoder.encode(Body(kind: kind.rawValue, message: message, version: version, source: Self.source, id: id))
        guard data.count <= Self.jsonLimit else { throw JXLFeedbackError.tooLarge }
        return data
    }

    func fragment() throws -> String {
        try json().base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    func url() throws -> URL {
        let encoded = try fragment()
        guard let url = URL(string: Self.page + encoded) else { throw JXLFeedbackError.tooLarge }
        return url
    }
}

struct JXLFeedbackSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var kind: JXLFeedbackKind = .bug
    @State private var message = ""
    @State private var reportID = JXLFeedbackReport.newID()
    @State private var status = ""
    @State private var failed = false
    @FocusState private var focused: Bool

    private var ready: Bool { JXLFeedbackReport.isAcceptable(message) }
    private var tooLong: Bool {
        let text = JXLFeedbackReport.trimmed(message)
        return text.utf16.count > JXLFeedbackReport.messageLimit || text.utf8.count > JXLFeedbackReport.byteLimit
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Kind", selection: $kind) {
                        ForEach(JXLFeedbackKind.allCases) { Text($0.title).tag($0) }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .labelsHidden()
                    .accessibilityLabel("Feedback kind")
                    .accessibilityHint("Chooses whether this report is a problem, an idea, or other feedback.")
                    .accessibilityIdentifier("jxl-feedback-kind")
                    TextField("Message", text: $message, axis: .vertical)
                        .lineLimit(4...10)
                        .focused($focused)
                        .accessibilityLabel("Message")
                        .accessibilityHint("Enter your feedback message.")
                        .accessibilityIdentifier("jxl-feedback-message")
                } footer: {
                    if tooLong {
                        Text("This report is too long. Please shorten it.")
                            .accessibilityIdentifier("jxl-feedback-status")
                    } else if !status.isEmpty {
                        Text(status)
                            .foregroundStyle(failed ? Color.red : Color.secondary)
                            .accessibilityIdentifier("jxl-feedback-status")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") {
                        focused = false
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        dismiss()
                    }
                        .accessibilityHint("Closes the feedback sheet.")
                        .accessibilityIdentifier("jxl-feedback-close")
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { focused = false }
                        .accessibilityHint("Dismisses the keyboard.")
                        .accessibilityIdentifier("jxl-feedback-keyboard-done")
                }
            }
            .jxlBottomActionBar {
                VStack(alignment: .leading, spacing: 6) {
                    Button(action: report) {
                        Text("Report").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                    .disabled(!ready)
                    .accessibilityHint("Opens your feedback report in your browser to submit.")
                    .accessibilityIdentifier("jxl-feedback-report")
                    Text(JXLFeedbackReport.attributedNote)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .tint(.secondary)
                        .accessibilityIdentifier("jxl-feedback-note")
                }
            }
            .onChange(of: message) { reset() }
            .onChange(of: kind) { reset() }
            .onChange(of: tooLong) { _, overLimit in
                if overLimit {
                    announceFeedbackVoiceOver(String(localized: "This report is too long. Please shorten it."))
                }
            }
            .onChange(of: status) { _, nextStatus in
                if !nextStatus.isEmpty {
                    announceFeedbackVoiceOver(nextStatus)
                }
            }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationSizing(.form)
        .presentationBackground(Color(.systemGroupedBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-feedback-sheet")
        .onAppear { focused = true }
        .onDisappear {
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
    }

    private func announceFeedbackVoiceOver(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning, !text.isEmpty else { return }
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func reset() {
        reportID = JXLFeedbackReport.newID()
        status = ""
        failed = false
    }

    private func report() {
        do {
            let submittedID = reportID
            let url = try JXLFeedbackReport(kind: kind, message: message, id: submittedID).url()
            openURL(url) { accepted in
                guard reportID == submittedID else { return }
                failed = !accepted
                status = accepted ? String(localized: "Opened in your browser.") : String(localized: "Could not open your browser. Your report is still here.")
            }
        } catch {
            failed = true
            status = String(localized: "This report is too long. Please shorten it.")
        }
    }
}
