// SPDX-License-Identifier: MIT
// Feedback: the report Rapier's `editor/feedback.js` builds, opened in the person's own browser. The app sends
// nothing itself. The site's feedback page posts the report; `feedback-server.js` checks it.
import SwiftUI

enum JXLFeedbackKind: String, CaseIterable, Identifiable {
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

enum JXLFeedbackError: Error, Equatable {
    case empty
    case tooLong
    case tooLarge
}

/// One report. The limits are the server's: a trimmed message of at most 1,600 characters and 3,000 UTF-8 bytes, a
/// version of letters, digits, dots and dashes, a source of letters, digits and dashes (at most 32), a UUID v4 id, and
/// JSON under 3,800 bytes before it is encoded.
struct JXLFeedbackReport {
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

    /// A fresh id for each new draft. A retry of the same draft keeps its id, so a second tap never files a second report.
    static func newID() -> String { UUID().uuidString.lowercased() }

    static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    static var appVersion: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? ""
    }

    /// Letters, digits, dots and dashes only, at most 40. Never empty: the server refuses an empty version.
    static func cleanVersion(_ raw: String) -> String {
        var kept = String.UnicodeScalarView()
        for scalar in raw.unicodeScalars where scalar.isASCII && (CharacterSet.alphanumerics.contains(scalar) || scalar == "." || scalar == "-") {
            if kept.count >= versionLimit { break }
            kept.append(scalar)
        }
        let text = String(kept)
        return text.isEmpty ? "0" : text
    }

    /// The text length the server counts: UTF-16 units, as JavaScript counts a string.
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

    /// Base64url without padding, as `feedback.js` encodes it.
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

/// The sheet: a kind, one field and Report. It opens the person's browser and keeps the text until they clear it.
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
                    } else {
                        Text("Opens in your browser.")
                    }
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes the feedback sheet.")
                        .accessibilityIdentifier("jxl-feedback-close")
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: report) {
                    Text("Report").frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .disabled(!ready)
                .padding(.horizontal, 20)
                .padding(.bottom, 8)
                .accessibilityHint("Opens your feedback report in your browser to submit.")
                .accessibilityIdentifier("jxl-feedback-report")
            }
            // A new draft is a new report id, so an edit never reuses the id of an earlier report.
            .onChange(of: message) { reset() }
            .onChange(of: kind) { reset() }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-feedback-sheet")
        .onAppear { focused = true }
    }

    private func reset() {
        reportID = JXLFeedbackReport.newID()
        status = ""
        failed = false
    }

    private func report() {
        do {
            let url = try JXLFeedbackReport(kind: kind, message: message, id: reportID).url()
            openURL(url) { accepted in
                failed = !accepted
                status = accepted ? "Opened in your browser." : "Could not open your browser. Your report is still here."
            }
        } catch {
            failed = true
            status = "This report is too long. Please shorten it."
        }
    }
}
