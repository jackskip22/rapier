// SPDX-License-Identifier: MIT
import SwiftUI
import UIKit

enum OpusFeedbackKind: String, CaseIterable, Identifiable, Sendable {
    case bug, idea, other
    var id: String { rawValue }
    var title: String {
        switch self {
        case .bug: return "Problem"
        case .idea: return "Idea"
        case .other: return "Other"
        }
    }
}

enum OpusFeedbackError: LocalizedError, Equatable, Sendable {
    case empty
    case tooLong
    case tooLarge

    var errorDescription: String? {
        switch self {
        case .empty:
            return "Write a note before sending feedback."
        case .tooLong:
            return "Shorten your note to 1,600 characters or fewer."
        case .tooLarge:
            return "Shorten your note so it fits in one report."
        }
    }
}

struct OpusFeedbackReport: Sendable {
    static let note = "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22"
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
    static let source = "opus-ios"
    static let page = "https://rapier.website/feedback#r="
    static let messageLimit = 1600
    static let byteLimit = 3000
    static let jsonLimit = 3800
    static let versionLimit = 40

    let kind: OpusFeedbackKind
    let message: String
    let version: String
    let id: String

    init(kind: OpusFeedbackKind, message: String, version: String? = nil, id: String = OpusFeedbackReport.newID()) {
        self.kind = kind
        self.message = OpusFeedbackReport.trimmed(message)
        self.version = OpusFeedbackReport.cleanVersion(version ?? OpusFeedbackReport.appVersion)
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
        guard !message.isEmpty else { throw OpusFeedbackError.empty }
        guard message.utf16.count <= Self.messageLimit, message.utf8.count <= Self.byteLimit else { throw OpusFeedbackError.tooLong }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        let data = try encoder.encode(Body(kind: kind.rawValue, message: message, version: version, source: Self.source, id: id))
        guard data.count <= Self.jsonLimit else { throw OpusFeedbackError.tooLarge }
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
        guard let url = URL(string: Self.page + encoded) else { throw OpusFeedbackError.tooLarge }
        return url
    }
}

struct OpusFeedbackSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var kind: OpusFeedbackKind = .bug
    @State private var message = ""
    @State private var reportID = OpusFeedbackReport.newID()
    @State private var status = ""
    @FocusState private var focused: Bool

    private var ready: Bool { OpusFeedbackReport.isAcceptable(message) }
    private var tooLong: Bool {
        let text = OpusFeedbackReport.trimmed(message)
        return text.utf16.count > OpusFeedbackReport.messageLimit || text.utf8.count > OpusFeedbackReport.byteLimit
    }

    var body: some View {
        OpusSheet(title: "Report", id: "opus-feedback", isTall: true) {
            VStack(alignment: .leading, spacing: 20) {
                Picker("Kind", selection: $kind) {
                    ForEach(OpusFeedbackKind.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityIdentifier("opus-feedback-kind")
                VStack(spacing: 6) {
                    TextField("", text: $message, axis: .vertical)
                        .lineLimit(4...12)
                        .focused($focused)
                        .accessibilityLabel("Feedback")
                        .accessibilityIdentifier("opus-feedback-message")
                    Rectangle().fill(.quaternary).frame(height: 1)
                }
                .contentShape(.rect)
                .onTapGesture { focused = true }
                Button(action: report) { OpusButtonTitle("Report").fontWeight(.semibold) }
                    .buttonStyle(.glass(ready ? OpusTheme.prominentGlass : .clear))
                    .controlSize(.large)
                    .disabled(!ready)
                    .frame(maxWidth: .infinity)
                    .accessibilityHint(reportAccessibilityHint)
                    .accessibilityIdentifier("opus-feedback-report")
                if let notice {
                    Text(notice)
                        .font(.footnote)
                        .frame(maxWidth: .infinity)
                        .multilineTextAlignment(.center)
                        .accessibilityIdentifier("opus-feedback-status")
                }
                Text(OpusFeedbackReport.attributedNote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .tint(.secondary)
                    .accessibilityIdentifier("opus-feedback-note")
            }
            .padding(.horizontal, OpusSheet<EmptyView>.margin)
            .padding(.vertical, 12)
        }
        .onChange(of: message) { reset() }
        .onChange(of: kind) { reset() }
        .onChange(of: notice) { _, notice in
            if let notice { announceFeedbackVoiceOver(notice) }
        }
        .onAppear { focused = true }
    }

    private var notice: String? {
        tooLong ? "This report is too long. Please shorten it." : status.isEmpty ? nil : status
    }

    private var reportAccessibilityHint: String {
        if ready {
            return "Opens your report in Safari so you can send it."
        }
        if tooLong {
            return "Shorten your message to enable sending."
        }
        return "Enter a message to enable sending."
    }

    private func announceFeedbackVoiceOver(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning, !text.isEmpty else { return }
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func reset() {
        reportID = OpusFeedbackReport.newID()
        status = ""
    }

    private func report() {
        do {
            let submittedID = reportID
            let url = try OpusFeedbackReport(kind: kind, message: message, id: submittedID).url()
            openURL(url) { accepted in
                guard reportID == submittedID else { return }
                status = accepted ? "Opened in your browser." : "Could not open your browser. Your report is still here."
            }
        } catch {
            status = "This report is too long. Please shorten it."
        }
    }
}
