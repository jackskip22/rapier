// SPDX-License-Identifier: MIT
// The converter's information sheet: explains Exact and Smaller, Quality number, Effort 1 to 10,
// Size limit, Longer side, Remove location, Progressive JPEG XL, what is kept, links, and licenses.
import Foundation
import SwiftUI

struct JXLConverterAboutSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("About rapier-jxl") {
                    Text("JPEG XL is powered by rapier-jxl, an open source MIT-licensed JPEG XL encoder built on WebAssembly SIMD and WebGPU with no external dependencies.")
                    Text("Nothing is uploaded.")
                }

                Section("Quality") {
                    LabeledContent("Smaller") {
                        Text("Starts at quality 90 (High), which looks like the original at normal size and takes much less space. Quality 95 (Very high) keeps fine detail even when zoomed in.")
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent("Exact") {
                        Text("Quality 100 (Lossless) keeps every pixel unchanged. For a JPEG, it shrinks the file and still restores the exact original JPEG.")
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent("Quality number") {
                        Text("Pick any number from 1 (Small) to 100 (Best) in Advanced.")
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Effort") {
                    Text("Effort runs from 1 (Fast) to 10 (Small) while keeping the same visual quality. Effort 7 is the default.")
                    Text("Effort 9 takes noticeably longer for a smaller file. Effort 10 makes smaller lossless photos than any other image format's top effort, and a 12 MP photo can take 20 to 30 minutes, depending on your device.")
                }

                Section("Advanced") {
                    LabeledContent("Size limit") {
                        Text("Finds the highest quality up to your setting that fits within 100 KB, 250 KB, 500 KB, 1 MB, or 2 MB.")
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent("Longer side") {
                        Text("Scales larger photos down to 1920, 1280, or 640 pixels on their longer edge in linear light. Smaller photos stay at their original size.")
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent("Remove location") {
                        Text("Removes GPS coordinates from EXIF and XMP metadata while keeping the capture date and camera details.")
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent("Progressive") {
                        Text("Stores a small whole preview first (1:8, then 1:4, then full detail) so large pictures appear early while loading, adding about 6% to file size.")
                            .foregroundStyle(.secondary)
                    }
                }

                Section("What Is Kept") {
                    Text("Alpha transparency, HDR gain maps and HLG/PQ wide-gamut color, 16-bit precision, embedded ICC profiles, Display P3, capture dates, camera details, and original filenames.")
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

                Section("Licenses") {
                    NavigationLink("Open Source Licenses") {
                        JXLLicensesView()
                    }
                    .accessibilityHint("Shows the full open source licenses for rapier-jxl and Mediabunny.")
                    .accessibilityIdentifier("jxl-about-licenses")
                }
            }
            .navigationTitle("About JPEG XL")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .accessibilityHint("Closes About JPEG XL.")
                        .accessibilityIdentifier("jxl-convert-about-done")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-convert-about-sheet")
    }
}

struct JXLLicensesView: View {
    struct Entry: Identifiable {
        let id: String
        let title: String
        let summary: String
        let relativePath: String
    }

    private let entries: [Entry] = [
        Entry(
            id: "rapier-jxl",
            title: "rapier-jxl",
            summary: "MIT License",
            relativePath: "jpegxl/LICENSE"
        ),
        Entry(
            id: "mediabunny",
            title: "Mediabunny 1.66.5",
            summary: "Mozilla Public License 2.0",
            relativePath: "vendor/MPL-2.0.txt"
        ),
        Entry(
            id: "third-party",
            title: "Third-Party Notices",
            summary: "Bundled codec notices",
            relativePath: "jpegxl/THIRD_PARTY_NOTICES"
        ),
    ]

    var body: some View {
        List(entries) { entry in
            NavigationLink {
                ScrollView {
                    Text(Self.loadLicenseText(relativePath: entry.relativePath))
                        .font(.caption.monospaced())
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                        .textSelection(.enabled)
                }
                .navigationTitle(entry.title)
                .navigationBarTitleDisplayMode(.inline)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.title)
                        .font(.body)
                    Text(entry.summary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Licenses")
        .navigationBarTitleDisplayMode(.inline)
    }

    static func loadLicenseText(relativePath: String) -> String {
        if let engineDir = Bundle.main.url(forResource: "EngineWeb", withExtension: nil) {
            let fileURL = engineDir.appendingPathComponent(relativePath, isDirectory: false)
            if let text = try? String(contentsOf: fileURL, encoding: .utf8), !text.isEmpty {
                return text
            }
        }
        return "Bundled license file (\(relativePath)) is staged by stage-jxl.mjs."
    }
}
