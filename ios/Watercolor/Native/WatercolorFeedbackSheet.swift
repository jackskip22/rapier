// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

enum WatercolorLinks {
    static let privacy = URL(string: "https://rapier.website/privacy")
}

struct WatercolorFeedbackMenuSection: View {
    @Binding var isPresented: Bool
    @Binding var licensesPresented: Bool
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section {
            Button("Feedback", systemImage: "bubble.left") { isPresented = true }
                .accessibilityHint("Opens a sheet to send a bug report or note")
                .accessibilityIdentifier("wc-more-item-feedback")
            Button("Privacy", systemImage: "hand.raised") {
                if let url = WatercolorLinks.privacy { openURL(url) }
            }
                .accessibilityHint("Opens the privacy policy in Safari")
                .accessibilityIdentifier("wc-more-item-privacy")
            Button("Licenses", systemImage: "doc.plaintext") { licensesPresented = true }
                .accessibilityHint("Opens bundled open-source licenses")
                .accessibilityIdentifier("wc-more-item-licenses")
        }
    }
}

struct WatercolorLicensesSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var licensesText: String?

    private struct ManifestNotices: Decodable {
        struct Entry: Decodable {
            let file: String
        }
        let notices: [Entry]?
    }

    nonisolated static func combinedLicensesText(
        bundleDirectory: URL? = Bundle.main.url(forResource: "WebBundle", withExtension: nil)
    ) -> String {
        guard let dir = bundleDirectory else {
            return "Bundled open-source licenses are unavailable."
        }
        var filenames: [String] = []
        let manifestURL = dir.appendingPathComponent("manifest.json", isDirectory: false)
        if let data = try? Data(contentsOf: manifestURL),
           let decoded = try? JSONDecoder().decode(ManifestNotices.self, from: data),
           let entries = decoded.notices {
            for entry in entries where !entry.file.isEmpty && !filenames.contains(entry.file) {
                filenames.append(entry.file)
            }
        }
        for fallback in ["LICENSE", "LICENSE-MIT"] where !filenames.contains(fallback) {
            filenames.append(fallback)
        }
        var sections: [String] = []
        for file in filenames {
            let fileURL = dir.appendingPathComponent(file, isDirectory: false)
            if let text = try? String(contentsOf: fileURL, encoding: .utf8) {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty, !sections.contains(where: { $0.contains(trimmed) }) {
                    sections.append(trimmed)
                }
            }
        }
        if sections.isEmpty {
            return "Bundled open-source licenses are unavailable."
        }
        return sections.joined(separator: "\n\n")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                if let licensesText {
                    Text(licensesText)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                        .accessibilityIdentifier("wc-licenses-text")
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, minHeight: 160)
                        .accessibilityLabel("Loading licenses")
                }
            }
            .navigationTitle("Licenses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes Licenses")
                        .accessibilityIdentifier("wc-licenses-done")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-licenses-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .task {
            guard licensesText == nil else { return }
            let loaded = await Task.detached(priority: .userInitiated) {
                Self.combinedLicensesText()
            }.value
            licensesText = loaded
        }
    }
}

struct WatercolorFeedbackSheet: View {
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
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var draft = WatercolorFeedbackDraft()
    @State private var status = ""
    @State private var validationError: WatercolorFeedback.ValidationError? = .emptyMessage
    @FocusState private var isMessageFocused: Bool

    private var messageIsValid: Bool { validationError == nil }

    private var statusText: String {
        switch validationError {
        case nil, .emptyMessage:
            return status
        case .messageTooLong, .reportTooLarge:
            return "Please shorten your report."
        case .invalidVersion, .invalidID, .invalidURL:
            return "Couldn’t prepare the report."
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("What happened?", text: $draft.message, axis: .vertical)
                        .lineLimit(3...6)
                        .textFieldStyle(.roundedBorder)
                        .focused($isMessageFocused)
                        .accessibilityLabel("What happened?")
                        .accessibilityHint("Describe the problem or suggestion")
                        .accessibilityIdentifier("wc-feedback-message")
                    Button("Report", action: report)
                        .buttonStyle(.borderedProminent)
                        .disabled(!messageIsValid)
                        .accessibilityHint("Opens your report in Safari")
                        .accessibilityIdentifier("wc-feedback-report")
                    Text(WatercolorFeedbackSheet.attributedNote)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .tint(.secondary)
                        .accessibilityIdentifier("wc-feedback-note")
                    if !statusText.isEmpty {
                        Text(statusText)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("wc-feedback-status")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") {
                        isMessageFocused = false
                        dismiss()
                    }
                        .accessibilityHint("Closes feedback")
                        .accessibilityIdentifier("wc-feedback-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-feedback-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .onChange(of: draft.message) { _, next in
            status = ""
            validationError = WatercolorFeedback.validationError(for: next)
        }
        .onDisappear { isMessageFocused = false }
    }

    private func report() {
        guard messageIsValid else { return }
        let submittedDraft = draft
        do {
            let url = try submittedDraft.reportURL()
            openURL(url) { accepted in
                guard draft.reportID == submittedDraft.reportID else { return }
                status = accepted ? "Opened in your browser." : "Couldn’t open your browser."
            }
        } catch {
            status = "Couldn’t open the report. Please try again."
        }
    }
}
