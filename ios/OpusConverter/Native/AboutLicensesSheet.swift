import SwiftUI

/// About: sculpted acoustic header, app version, offline guarantee, and bundled open-source licenses
/// (Mediabunny's MPL 2.0 and codec notices, both verified by `OpusSchemeHandler`).
struct AboutLicensesSheet: View {
    static let privacyPolicyURLString = "https://shrinker.video/privacy"
    static var privacyPolicyURL: URL? { URL(string: privacyPolicyURLString) }

    let appVersion: String
    let mplNoticeText: String
    let thirdPartyNoticesText: String
    @Environment(\.dismiss) private var dismiss
    @State private var reporting = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 6) {
                        OpusAcousticTile(side: 52)
                        Text("Opus Converter")
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        Text("Private, offline audio conversion.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 2)
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                .listRowBackground(Color.clear)

                Section {
                    LabeledContent("Version", value: appVersion)
                    LabeledContent("Network Access", value: "None")
                    if let privacyURL = Self.privacyPolicyURL {
                        Link("Privacy Policy", destination: privacyURL)
                            .accessibilityLabel("Privacy Policy")
                            .accessibilityHint("Opens the Opus Converter privacy policy in your browser.")
                            .accessibilityIdentifier("opus.privacyPolicy")
                    }
                }
                Section("Licenses") {
                    NavigationLink("Mediabunny (MPL 2.0)") {
                        OpusLicenseText(title: "Mediabunny", text: mplNoticeText)
                    }
                    .accessibilityHint("Opens the Mozilla Public License 2.0 text for Mediabunny.")
                    NavigationLink("Third-Party Notices") {
                        OpusLicenseText(title: "Third-Party Notices", text: thirdPartyNoticesText)
                    }
                    .accessibilityHint("Opens bundled third-party open-source notices.")
                }
                Section("Feedback") {
                    Button("Report") { reporting = true }
                        .accessibilityHint("Opens the feedback form.")
                        .accessibilityIdentifier("opus-feedback")
                }
            }
            .listSectionSpacing(.compact)
            .navigationTitle("About")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes About.")
                        .accessibilityIdentifier("opus.aboutDone")
                }
            }
            .sheet(isPresented: $reporting) {
                OpusFeedbackSheet()
                    .preferredColorScheme(.dark)
            }
        }
        .tint(OpusTheme.accent)
        .preferredColorScheme(.dark)
    }
}

struct OpusLicenseText: View {
    let title: String
    let text: String

    var body: some View {
        ScrollView {
            Text(text)
                .font(.footnote)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
                .accessibilityIdentifier("opus.licenseText")
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
