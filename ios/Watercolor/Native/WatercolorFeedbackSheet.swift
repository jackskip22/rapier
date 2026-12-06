// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

/// The same feedback entry is used by the studio and the registry layouts on older systems.
struct WatercolorFeedbackMenuSection: View {
    @Binding var isPresented: Bool

    var body: some View {
        Section("Feedback") {
            Button("Report", systemImage: "bubble.left") { isPresented = true }
                .accessibilityHint("Opens a sheet to send a bug report or note")
                .accessibilityIdentifier("wc-more-item-feedback")
        }
    }
}

struct WatercolorFeedbackSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var message = ""
    @State private var status = "Opens in your browser."

    private var messageIsValid: Bool { WatercolorFeedback.isValidMessage(message) }

    private var statusText: String {
        guard !WatercolorFeedback.trimmedMessage(message).isEmpty, !messageIsValid else { return status }
        do {
            _ = try WatercolorFeedback.reportURL(message: message)
            return status
        } catch WatercolorFeedback.ValidationError.emptyMessage {
            return status
        } catch WatercolorFeedback.ValidationError.messageTooLong,
                WatercolorFeedback.ValidationError.reportTooLarge {
            return "Please shorten your report."
        } catch {
            return "Couldn’t prepare the report."
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("What happened?", text: $message, axis: .vertical)
                        .lineLimit(3...6)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityLabel("What happened?")
                        .accessibilityHint("Describe the problem or suggestion")
                        .accessibilityIdentifier("wc-feedback-message")
                    Button("Report", action: report)
                        .buttonStyle(.borderedProminent)
                        .disabled(!messageIsValid)
                        .accessibilityHint("Opens your report in Safari")
                        .accessibilityIdentifier("wc-feedback-report")
                    Text(statusText)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("wc-feedback-status")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes feedback")
                        .accessibilityIdentifier("wc-feedback-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-feedback-sheet")
        .presentationDetents([.medium, .large])
        .modifier(WatercolorLegacySheetMaterialModifier())
        .onChange(of: message) { _, _ in status = "Opens in your browser." }
    }

    private func report() {
        guard messageIsValid else { return }
        let submittedMessage = message
        do {
            let url = try WatercolorFeedback.reportURL(message: submittedMessage)
            openURL(url) { accepted in
                guard message == submittedMessage else { return }
                status = accepted ? "Opened in your browser." : "Couldn’t open your browser."
            }
        } catch {
            status = "Couldn’t open the report. Please try again."
        }
    }
}

/// On iOS 26+, system sheets adopt native Liquid Glass automatically in Light Mode and use Apple's
/// system `.ultraThickMaterial` in Dark Mode so text stays at system contrast over light paper.
private struct WatercolorLegacySheetMaterialModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            if colorScheme == .dark {
                content.presentationBackground(.ultraThickMaterial)
            } else {
                content
            }
        } else {
            content.presentationBackground(.regularMaterial)
        }
    }
}
