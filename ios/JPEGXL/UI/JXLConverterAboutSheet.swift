// SPDX-License-Identifier: MIT
import Foundation
import SwiftUI
import UIKit

struct JXLConverterAboutSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var showingLicenses = false

    var body: some View {
        NavigationStack {
            List {
                Section("About rapier-jxl") {
                    Text("JPEG XL is powered by rapier-jxl, an open source MIT-licensed JPEG XL encoder built on WebAssembly SIMD and WebGPU with no external dependencies.")
                    Text("Nothing is uploaded.")
                }

                Section("What Is Kept") {
                    Text("Alpha transparency, HDR gain maps and HLG/PQ wide-gamut color, 16-bit precision, embedded ICC profiles, Display P3, capture dates, camera details, and original filenames.")
                    Text("ProRAW photos stay exact at any quality.")
                }

                Section("Links") {
                    if let githubURL = URL(string: "https://github.com/jackskip22/rapier-jxl") {
                        Link("rapier-jxl on GitHub", destination: githubURL)
                            .accessibilityHint("Opens the rapier-jxl source repository in your browser.")
                            .accessibilityIdentifier("jxl-about-github")
                    }
                    if let webURL = URL(string: "https://rapier.website/jxl") {
                        Link("JPEG XL Converter on the Web", destination: webURL)
                            .accessibilityHint("Opens the web JPEG XL converter in your browser.")
                            .accessibilityIdentifier("jxl-about-web")
                    }
                }

                Section {
                    Button("Licenses") { showingLicenses = true }
                        .accessibilityHint("Opens bundled open-source licenses.")
                        .accessibilityIdentifier("jxl-about-licenses")
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("About JPEG XL")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .accessibilityHint("Closes About JPEG XL.")
                        .accessibilityIdentifier("jxl-convert-about-done")
                }
            }
            .sheet(isPresented: $showingLicenses) {
                JXLLicensesSheet()
            }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationSizing(.form)
        .presentationBackground(Color(.systemGroupedBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-convert-about-sheet")
    }
}

struct JXLLicensesSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var licensesText = ""

    nonisolated static let licenseRelativePaths: [String] = [
        "jpegxl/LICENSE",
        "vendor/MPL-2.0.txt",
        "jpegxl/THIRD_PARTY_NOTICES",
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(licensesText)
                    .font(.caption.monospaced())
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("jxl-licenses-text")
            }
            .task {
                guard licensesText.isEmpty else { return }
                licensesText = await Task.detached(priority: .userInitiated) {
                    Self.combinedLicensesText()
                }.value
            }
            .background(Color(.systemBackground))
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
            .navigationTitle("Licenses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .accessibilityHint("Closes Licenses.")
                        .accessibilityIdentifier("jxl-licenses-done")
                }
            }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationSizing(.form)
        .presentationBackground(Color(.systemBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-licenses-sheet")
    }

    nonisolated static func combinedLicensesText(
        engineDirectory: URL? = Bundle.main.url(forResource: "EngineWeb", withExtension: nil)
    ) -> String {
        guard let engineDir = engineDirectory else {
            return String(localized: "Bundled open-source licenses are unavailable.")
        }
        var sections: [String] = []
        for relativePath in licenseRelativePaths {
            let fileURL = engineDir.appendingPathComponent(relativePath, isDirectory: false)
            if let text = Log.io.catching("read bundled license notice", { try String(contentsOf: fileURL, encoding: .utf8) }) {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty, !sections.contains(where: { $0.contains(trimmed) }) {
                    sections.append(trimmed)
                }
            }
        }
        if sections.isEmpty {
            return String(localized: "Bundled open-source licenses are unavailable.")
        }
        return sections.joined(separator: "\n\n")
    }
}
