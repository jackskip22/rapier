// SPDX-License-Identifier: MIT
// Share Extension (`app.jpegxl.share`) entry point.
// Copies shared `NSItemProvider` image attachments directly on disk inside a hidden `.batch-<uuid>`
// staging directory in `JXLSharedContainer` (`group.app.jpegxl`), then publishes the entire batch
// atomically with one `FileManager.moveItem` so no half batch is ever visible.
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
    private var activeBatch: JXLSharedContainer.StagingBatch?
    private var finishedStaging = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let titleLabel = UILabel()
        titleLabel.text = "Convert to JPEG XL"
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 0
        titleLabel.accessibilityTraits.insert(.header)
        titleLabel.accessibilityIdentifier = "jxl-share-title"

        statusLabel.text = "Staging shared images..."
        statusLabel.font = .preferredFont(forTextStyle: .body)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.textColor = .secondaryLabel
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0
        statusLabel.accessibilityIdentifier = "jxl-share-status"

        var doneConfig = UIButton.Configuration.filled()
        doneConfig.title = "Done"
        doneConfig.cornerStyle = .capsule
        doneConfig.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 28, bottom: 10, trailing: 28)
        doneButton.configuration = doneConfig
        doneButton.titleLabel?.adjustsFontForContentSizeCategory = true
        doneButton.isPointerInteractionEnabled = true
        applyContrastAppearance()
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (vc: ShareViewController, _) in
            vc.applyContrastAppearance()
        }
        doneButton.accessibilityLabel = "Done"
        doneButton.accessibilityHint = "Closes the share sheet after staging your images."
        doneButton.accessibilityIdentifier = "jxl-share-done"
        doneButton.addTarget(self, action: #selector(doneTapped), for: .touchUpInside)

        let scrollView = UIScrollView()
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = false
        view.addSubview(scrollView)

        let stack = UIStackView(arrangedSubviews: [titleLabel, statusLabel, doneButton])
        stack.axis = .vertical
        stack.spacing = 16
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(stack)

        let centerConstraint = stack.centerYAnchor.constraint(equalTo: scrollView.frameLayoutGuide.centerYAnchor)
        centerConstraint.priority = .defaultHigh

        NSLayoutConstraint.activate([
            scrollView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(greaterThanOrEqualTo: scrollView.contentLayoutGuide.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -48),
            doneButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            doneButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 88),
            centerConstraint,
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

        let batch = JXLSharedContainer.shared.beginBatch()
        activeBatch = batch
        var stagedCount = 0
        var lastError: String?

        for (idx, provider) in providers.enumerated() {
            if Task.isCancelled {
                batch.discard()
                return
            }
            statusLabel.text = "Staging image \(idx + 1) of \(providers.count)..."
            do {
                _ = try await Self.stageProvider(provider, index: idx, into: batch)
                if Task.isCancelled {
                    batch.discard()
                    return
                }
                stagedCount += 1
            } catch {
                if JXLUserErrorFormatter.isUserCanceled(error) {
                    batch.discard()
                    return
                }
                if JXLDiskSpace.isOutOfSpaceError(error) {
                    lastError = JXLDiskSpace.outOfSpaceMessage
                    break
                }
                lastError = JXLUserErrorFormatter.plainMessage(for: error)
            }
        }

        if stagedCount > 0 {
            do {
                _ = try batch.publish()
            } catch {
                batch.discard()
                stagedCount = 0
                lastError = JXLDiskSpace.isOutOfSpaceError(error)
                    ? JXLDiskSpace.outOfSpaceMessage
                    : JXLUserErrorFormatter.plainMessage(for: error)
            }
        } else {
            batch.discard()
        }

        finishedStaging = true
        activeBatch = nil
        if stagedCount > 0 {
            statusLabel.text = Self.addedMessage(count: stagedCount, skipped: lastError)
        } else {
            statusLabel.text = lastError ?? "Could not add shared photos."
        }
        if UIAccessibility.isVoiceOverRunning, let spoken = statusLabel.text, !spoken.isEmpty {
            UIAccessibility.post(notification: .announcement, argument: spoken)
        }
    }

    private func applyContrastAppearance() {
        let highContrast = UIAccessibility.isDarkerSystemColorsEnabled || traitCollection.accessibilityContrast == .high
        if highContrast {
            doneButton.layer.cornerRadius = 22
            doneButton.layer.borderWidth = 1.5
            doneButton.layer.borderColor = UIColor.label.resolvedColor(with: traitCollection).cgColor
        } else {
            doneButton.layer.borderWidth = 0
            doneButton.layer.borderColor = nil
        }
    }

    nonisolated private static func stageProvider(
        _ provider: NSItemProvider,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch
    ) async throws -> JXLSharedQueueItem {
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: false
        )
        let suggested = provider.suggestedName

        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLSharedQueueItem, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: preferredType) { tempURL, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: error)
                        }
                        return
                    }
                    guard let tempURL else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Attachment returned no file representation."))
                        return
                    }
                    do {
                        let ext = tempURL.pathExtension.isEmpty
                            ? (UTType(preferredType)?.preferredFilenameExtension ?? "jpg")
                            : tempURL.pathExtension
                        let base = ((suggested ?? tempURL.lastPathComponent) as NSString).deletingPathExtension
                        let cleanName = "\(base.isEmpty ? "Shared-\(index + 1)" : base).\(ext)"
                        let staged = try batch.addFile(
                            from: tempURL,
                            preferredFilename: cleanName,
                            typeIdentifier: preferredType
                        )
                        gate.resume(returning: staged)
                    } catch {
                        gate.resume(throwing: error)
                    }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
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
        if !finishedStaging {
            activeBatch?.discard()
            activeBatch = nil
        }
        extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
    }
}
