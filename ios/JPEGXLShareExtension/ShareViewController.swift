// SPDX-License-Identifier: MIT
import Foundation
import Synchronization
import UIKit
import UniformTypeIdentifiers

private final class ShareStagingCancelToken: Sendable {
    private struct State: Sendable {
        var canceled = false
        var activeProgress: Progress?
    }

    private let state = Mutex(State())

    var isCanceled: Bool {
        state.withLock { $0.canceled }
    }

    func install(_ progress: Progress?) {
        let shouldCancel = state.withLock { current -> Bool in
            if current.canceled {
                return true
            }
            current.activeProgress = progress
            return false
        }
        if shouldCancel {
            progress?.cancel()
        }
    }

    func cancel() {
        let active = state.withLock { current -> Progress? in
            current.canceled = true
            let prev = current.activeProgress
            current.activeProgress = nil
            return prev
        }
        active?.cancel()
    }
}

@MainActor
final class ShareViewController: UIViewController {
    private let activityIndicator = UIActivityIndicatorView(style: .medium)
    private let statusLabel = UILabel()
    private let doneButton = UIButton(type: .system)
    private let stagingTaskSlot = JXLTaskSlot()
    private var cancelToken = ShareStagingCancelToken()
    private var activeBatch: JXLSharedContainer.StagingBatch?
    private var finishedStaging = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let titleLabel = UILabel()
        titleLabel.text = String(localized: "Convert to JPEG XL")
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 0
        titleLabel.accessibilityTraits.insert(.header)
        titleLabel.accessibilityIdentifier = "jxl-share-title"

        statusLabel.text = String(localized: "Staging shared images...")
        statusLabel.font = .preferredFont(forTextStyle: .body)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.textColor = .secondaryLabel
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0
        statusLabel.accessibilityIdentifier = "jxl-share-status"

        activityIndicator.hidesWhenStopped = true
        activityIndicator.startAnimating()
        activityIndicator.accessibilityIdentifier = "jxl-share-spinner"

        doneButton.titleLabel?.adjustsFontForContentSizeCategory = true
        doneButton.isPointerInteractionEnabled = true
        doneButton.accessibilityIdentifier = "jxl-share-done"
        doneButton.addTarget(self, action: #selector(doneTapped), for: .touchUpInside)
        updateActionButtonState()
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (vc: ShareViewController, _) in
            vc.applyContrastAppearance()
        }

        let scrollView = UIScrollView()
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = false
        view.addSubview(scrollView)

        let stack = UIStackView(arrangedSubviews: [titleLabel, activityIndicator, statusLabel, doneButton])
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

        stagingTaskSlot.set(Task { [weak self] in
            await self?.stageIncomingAttachments()
        })
    }

    private func stageIncomingAttachments() async {
        guard let extensionItems = extensionContext?.inputItems as? [NSExtensionItem] else {
            finishedStaging = true
            activityIndicator.stopAnimating()
            updateActionButtonState()
            statusLabel.text = String(localized: "No shared items found.")
            return
        }

        var providers: [NSItemProvider] = []
        for item in extensionItems {
            if let attachments = item.attachments {
                for provider in attachments where JXLShareAttachmentStager.acceptsProvider(provider) {
                    providers.append(provider)
                }
            }
        }

        guard !providers.isEmpty else {
            finishedStaging = true
            activityIndicator.stopAnimating()
            updateActionButtonState()
            statusLabel.text = String(localized: "No supported image attachments found.")
            return
        }

        guard JXLSharedContainer.shared.isSharedWithAppGroup else {
            finishedStaging = true
            activityIndicator.stopAnimating()
            updateActionButtonState()
            let msg = String(localized: "Couldn\u{2019}t add photos from here. Open JPEG XL and choose them there.")
            statusLabel.text = msg
            if UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .announcement, argument: msg)
            }
            return
        }

        let token = ShareStagingCancelToken()
        cancelToken = token
        let batch = JXLSharedContainer.shared.beginBatch()
        activeBatch = batch
        var stagedCount = 0
        var lastError: String?

        for (idx, provider) in providers.enumerated() {
            if Task.isCancelled || token.isCanceled {
                batch.discard()
                return
            }
            statusLabel.text = String(localized: "Staging image \(idx + 1) of \(providers.count)...")
            do {
                _ = try await Self.stageProvider(provider, index: idx, into: batch, token: token)
                if Task.isCancelled || token.isCanceled {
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

        if Task.isCancelled || token.isCanceled {
            batch.discard()
            return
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
        activityIndicator.stopAnimating()
        updateActionButtonState()
        if stagedCount > 0 {
            statusLabel.text = Self.addedMessage(count: stagedCount, skipped: lastError)
        } else {
            statusLabel.text = lastError ?? String(localized: "Could not add shared photos.")
        }
        if UIAccessibility.isVoiceOverRunning, let spoken = statusLabel.text, !spoken.isEmpty {
            UIAccessibility.post(notification: .announcement, argument: spoken)
        }
    }

    private func updateActionButtonState() {
        var config = finishedStaging ? UIButton.Configuration.filled() : UIButton.Configuration.tinted()
        config.title = finishedStaging ? String(localized: "Done") : String(localized: "Cancel")
        config.cornerStyle = .capsule
        config.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 28, bottom: 10, trailing: 28)
        doneButton.configuration = config
        doneButton.accessibilityLabel = finishedStaging ? String(localized: "Done") : String(localized: "Cancel")
        doneButton.accessibilityHint = finishedStaging
            ? String(localized: "Closes the share sheet.")
            : String(localized: "Cancels adding shared images and closes the share sheet.")
        applyContrastAppearance()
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

    private static func stageProvider(
        _ provider: NSItemProvider,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch,
        token: ShareStagingCancelToken
    ) async throws -> JXLSharedQueueItem {
        try await JXLShareAttachmentStager.stageProvider(
            provider,
            index: index,
            into: batch,
            isCanceled: { token.isCanceled },
            onProgress: { token.install($0) }
        )
    }

    nonisolated static func addedMessage(count: Int, skipped: String?) -> String {
        guard let skipped else { return String(localized: "Added \(count) photos. They will convert the next time you open the app.") }
        return String(localized: "Added \(count) photos (some items skipped: \(skipped)). They will convert the next time you open the app.")
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        cancelActiveStagingIfUnfinished()
    }

    private func cancelActiveStagingIfUnfinished() {
        guard !finishedStaging else { return }
        cancelToken.cancel()
        stagingTaskSlot.cancel()
        activeBatch?.discard()
        activeBatch = nil
    }

    @objc private func doneTapped() {
        cancelActiveStagingIfUnfinished()
        stagingTaskSlot.cancel()
        extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
    }
}
