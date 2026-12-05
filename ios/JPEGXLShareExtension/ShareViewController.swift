// SPDX-License-Identifier: MIT
// Share Extension (`app.jpegxl.share`) entry point.
// Streams shared `NSItemProvider` image attachments directly to disk inside `JXLSharedContainer`
// (`group.app.jpegxl`) via `loadFileRepresentation` without decoding or holding full files in RAM,
// staying safely inside iOS's ~120 MB Share Extension Jetsam limit even on 48 MP ProRAW batches.
// The sheet reads "Convert to JPEG XL", says how many photos were added and that they convert the next time the app
// opens, and has one Done button (his word, 4 Dec 2026). A share extension cannot open its app, so it offers no Open button.
import Foundation
import UIKit
import UniformTypeIdentifiers

@MainActor
final class ShareViewController: UIViewController {
    private let statusLabel = UILabel()
    private let doneButton = UIButton(type: .system)
    private var stagingTask: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let titleLabel = UILabel()
        titleLabel.text = "Convert to JPEG XL"
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 0

        statusLabel.text = "Staging shared images..."
        statusLabel.font = .preferredFont(forTextStyle: .body)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.textColor = .secondaryLabel
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0

        var doneConfig = UIButton.Configuration.filled()
        doneConfig.title = "Done"
        doneConfig.cornerStyle = .capsule
        doneConfig.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 28, bottom: 10, trailing: 28)
        doneButton.configuration = doneConfig
        doneButton.titleLabel?.adjustsFontForContentSizeCategory = true
        doneButton.accessibilityLabel = "Done"
        doneButton.accessibilityHint = "Closes the share sheet after staging your images."
        doneButton.addTarget(self, action: #selector(doneTapped), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [titleLabel, statusLabel, doneButton])
        stack.axis = .vertical
        stack.spacing = 16
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor, constant: -16),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])

        stagingTask = Task { [weak self] in
            await self?.stageIncomingAttachments()
        }
    }

    deinit {
        stagingTask?.cancel()
    }

    private func stageIncomingAttachments() async {
        guard let extensionItems = extensionContext?.inputItems as? [NSExtensionItem] else {
            statusLabel.text = "No shared items found."
            return
        }

        var providers: [NSItemProvider] = []
        for item in extensionItems {
            if let attachments = item.attachments {
                for provider in attachments where provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    providers.append(provider)
                }
            }
        }

        guard !providers.isEmpty else {
            statusLabel.text = "No supported image attachments found."
            return
        }

        var stagedCount = 0
        var lastError: String?

        for (idx, provider) in providers.enumerated() {
            if Task.isCancelled { return }
            statusLabel.text = "Staging image \(idx + 1) of \(providers.count)..."
            do {
                _ = try await Self.stageProviderToSharedQueue(provider, index: idx)
                stagedCount += 1
            } catch {
                if JXLDiskSpace.isOutOfSpaceError(error) {
                    lastError = JXLDiskSpace.outOfSpaceMessage
                    break
                }
                lastError = error.localizedDescription
            }
        }

        if stagedCount > 0 {
            statusLabel.text = Self.addedMessage(count: stagedCount, skipped: lastError)
        } else {
            statusLabel.text = "Could not stage shared images: \(lastError ?? "unknown error")."
        }
    }

    nonisolated private static func stageProviderToSharedQueue(_ provider: NSItemProvider, index: Int) async throws -> JXLSharedQueueItem {
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: false
        )
        let suggested = provider.suggestedName

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLSharedQueueItem, Error>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: preferredType) { tempURL, error in
                if let error {
                    cont.resume(throwing: error)
                    return
                }
                guard let tempURL else {
                    cont.resume(throwing: JXLError(code: "JXL_INPUT", message: "Attachment returned no file representation."))
                    return
                }
                do {
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(preferredType)?.preferredFilenameExtension ?? "jpg")
                        : tempURL.pathExtension
                    let base = ((suggested ?? tempURL.lastPathComponent) as NSString).deletingPathExtension
                    let cleanName = "\(base.isEmpty ? "Shared-\(index + 1)" : base).\(ext)"
                    let staged = try JXLSharedContainer.shared.stageFile(
                        from: tempURL,
                        preferredFilename: cleanName,
                        typeIdentifier: preferredType
                    )
                    cont.resume(returning: staged)
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    /// "Added 3 photos. They will convert the next time you open the app." (his words, 4 Dec 2026), singular for one photo.
    nonisolated static func addedMessage(count: Int, skipped: String?) -> String {
        let added = count == 1 ? "Added 1 photo" : "Added \(count) photos"
        let skippedNote = skipped.map { " (some items skipped: \($0))" } ?? ""
        let pronoun = count == 1 ? "It" : "They"
        return "\(added)\(skippedNote). \(pronoun) will convert the next time you open the app."
    }

    @objc private func doneTapped() {
        stagingTask?.cancel()
        extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
    }
}
