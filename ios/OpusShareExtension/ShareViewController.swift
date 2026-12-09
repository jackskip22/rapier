import UIKit
import UniformTypeIdentifiers
#if canImport(OpusConverter)
@testable import OpusConverter
#endif

@MainActor
final class ShareViewController: UIViewController {
    let scrollView = UIScrollView()
    let statusLabel = UILabel()
    let spinner = UIActivityIndicatorView(style: .medium)
    let cancelButton = UIButton(type: .system)
    let doneButton = UIButton(type: .system)
    private var isShowingNotice = false
    private var didStart = false
    private(set) var didCancelStaging = false
    private var stagingTask: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = .systemBackground

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = false
        scrollView.showsHorizontalScrollIndicator = false
        view.addSubview(scrollView)

        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimating()

        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.text = "Preparing audio in Opus Converter…"
        statusLabel.font = .preferredFont(forTextStyle: .callout)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0
        statusLabel.accessibilityIdentifier = "opus.shareStatus"
        refreshContrastColors()

        var cancelConfig = UIButton.Configuration.glass()
        cancelConfig.title = "Cancel"
        cancelConfig.cornerStyle = .capsule
        cancelButton.configuration = cancelConfig
        cancelButton.accessibilityLabel = "Cancel"
        cancelButton.accessibilityHint = "Cancels preparing the shared audio file and closes the share sheet."
        cancelButton.accessibilityIdentifier = "opus.shareCancel"
        cancelButton.translatesAutoresizingMaskIntoConstraints = false
        cancelButton.addAction(UIAction { [weak self] _ in
            self?.cancelStaging()
        }, for: .touchUpInside)

        var buttonConfig = UIButton.Configuration.prominentGlass()
        buttonConfig.title = "Done"
        buttonConfig.cornerStyle = .capsule
        buttonConfig.baseBackgroundColor = UIColor(red: 18.0 / 255.0, green: 165.0 / 255.0, blue: 148.0 / 255.0, alpha: 0.6)
        buttonConfig.baseForegroundColor = .white
        doneButton.configuration = buttonConfig
        doneButton.accessibilityLabel = "Done"
        doneButton.accessibilityHint = "Closes the Opus Converter share sheet."
        doneButton.accessibilityIdentifier = "opus.shareDone"
        doneButton.translatesAutoresizingMaskIntoConstraints = false
        doneButton.isHidden = true
        doneButton.addAction(UIAction { [weak self] _ in
            self?.completeRequest()
        }, for: .touchUpInside)

        let contentContainer = UIView()
        contentContainer.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(contentContainer)

        let stack = UIStackView(arrangedSubviews: [spinner, statusLabel, cancelButton, doneButton])
        stack.axis = .vertical
        stack.spacing = 14
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentContainer.addSubview(stack)

        let safeArea = view.safeAreaLayoutGuide
        let minHeightConstraint = contentContainer.heightAnchor.constraint(greaterThanOrEqualTo: scrollView.frameLayoutGuide.heightAnchor)
        let exactHeightConstraint = contentContainer.heightAnchor.constraint(equalTo: scrollView.frameLayoutGuide.heightAnchor)
        exactHeightConstraint.priority = .defaultLow

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),

            contentContainer.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            contentContainer.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            contentContainer.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            contentContainer.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
            contentContainer.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),
            minHeightConstraint,
            exactHeightConstraint,

            stack.centerXAnchor.constraint(equalTo: contentContainer.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: contentContainer.centerYAnchor),
            stack.topAnchor.constraint(greaterThanOrEqualTo: contentContainer.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: contentContainer.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: contentContainer.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: contentContainer.trailingAnchor, constant: -24),
        ])

        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.refreshContrastColors()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didStart else { return }
        didStart = true
        stagingTask = Task { [weak self] in
            await self?.handleIncomingItems()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stagingTask?.cancel()
        stagingTask = nil
    }

    func cancelStaging() {
        guard !didCancelStaging else { return }
        didCancelStaging = true
        stagingTask?.cancel()
        stagingTask = nil
        spinner.stopAnimating()
        spinner.isHidden = true
        cancelButton.isEnabled = false
        extensionContext?.cancelRequest(
            withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)
        )
    }

    private func handleIncomingItems() async {
        guard !Task.isCancelled && !didCancelStaging else { return }
        guard let extensionItems = extensionContext?.inputItems as? [NSExtensionItem] else {
            presentNoticeAndWaitForDismissal(
                OpusSharedContainerError.unsupportedFile(nil).localizedDescription
            )
            return
        }

        var supportedCandidates: [(provider: NSItemProvider, typeIdentifier: String)] = []
        var firstProtectedName: String?
        var sawProtected = false
        var firstUnsupportedName: String?
        var totalAttachmentCount = 0

        for item in extensionItems {
            for provider in item.attachments ?? [] {
                totalAttachmentCount += 1
                let disposition = OpusSharedContainer.classifyAttachment(
                    registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
                    suggestedName: provider.suggestedName
                )
                switch disposition {
                case .supported(let matchedType):
                    supportedCandidates.append((provider, matchedType))
                case .protected(let protectedName):
                    if !sawProtected {
                        sawProtected = true
                        firstProtectedName = protectedName
                    }
                case .unsupported(let rejectedName):
                    if firstUnsupportedName == nil {
                        firstUnsupportedName = rejectedName
                    }
                }
            }
        }

        guard let first = supportedCandidates.first else {
            let message = sawProtected
                ? OpusSharedContainerError.protectedMedia(firstProtectedName).localizedDescription
                : OpusSharedContainerError.unsupportedFile(firstUnsupportedName).localizedDescription
            presentNoticeAndWaitForDismissal(message)
            return
        }

        let ignoredCount = max(0, totalAttachmentCount - 1)
        var stagedForCleanup: OpusSharedInboxItem?
        do {
            guard !Task.isCancelled && !didCancelStaging else { return }
            // NSItemProvider is not Sendable. This one is handed to the staging task and never touched here again.
            nonisolated(unsafe) let provider = first.provider
            let stagedItem = try await Self.stageProvider(provider, typeIdentifier: first.typeIdentifier)
            stagedForCleanup = stagedItem
            if Task.isCancelled || didCancelStaging {
                throw CancellationError()
            }
            let manifest = try OpusSharedContainer.writeBatchManifest(items: [stagedItem], ignoredCount: ignoredCount)
            stagedForCleanup = nil
            guard !Task.isCancelled && !didCancelStaging else { return }
            var didOpenHost = false
            if let launchURL = URL(string: "\(OpusSharedContainer.urlScheme)://shared?batch=\(manifest.batchId)") {
                didOpenHost = await openHostApp(url: launchURL)
            }
            guard !Task.isCancelled && !didCancelStaging else { return }
            if didOpenHost {
                completeRequest()
            } else {
                presentNoticeAndWaitForDismissal(
                    "Saved to Opus Converter. Open Opus Converter to convert \(stagedItem.originalName)."
                )
            }
        } catch {
            if let staged = stagedForCleanup {
                OpusSharedContainer.removeStagedItem(staged)
            }
            guard !Task.isCancelled && !didCancelStaging else { return }
            presentNoticeAndWaitForDismissal(error.localizedDescription)
        }
    }

    private func refreshContrastColors() {
        if isShowingNotice {
            statusLabel.textColor = .label
        } else {
            statusLabel.textColor = traitCollection.accessibilityContrast == .high ? .label : .secondaryLabel
        }
    }

    func presentNoticeAndWaitForDismissal(_ message: String) {
        isShowingNotice = true
        spinner.stopAnimating()
        spinner.isHidden = true
        cancelButton.isHidden = true
        statusLabel.textColor = .label
        statusLabel.text = message
        doneButton.isHidden = false
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .screenChanged, argument: statusLabel)
        }
    }

    private nonisolated static func stageProvider(
        _ provider: NSItemProvider,
        typeIdentifier: String
    ) async throws -> OpusSharedInboxItem {
        let suggested = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                guard let tempURL else {
                    continuation.resume(throwing: OpusSharedContainerError.streamOpenFailed)
                    return
                }
                do {
                    let resolvedName = OpusSharedContainer.resolvedMediaFileName(
                        suggestedName: suggested,
                        sourceURL: tempURL,
                        typeIdentifier: typeIdentifier
                    )
                    try OpusSharedContainer.validateSupportedMedia(
                        url: tempURL,
                        preferredName: resolvedName,
                        typeIdentifier: typeIdentifier
                    )
                    let mime = OpusSharedContainer.inferredMimeType(
                        for: tempURL,
                        preferredName: resolvedName,
                        typeIdentifier: typeIdentifier
                    )
                    let staged = try OpusSharedContainer.stageFileStreaming(
                        from: tempURL,
                        preferredName: resolvedName,
                        mimeType: mime,
                        typeIdentifier: typeIdentifier
                    )
                    continuation.resume(returning: staged)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private func openHostApp(url: URL) async -> Bool {
        guard let context = extensionContext else { return false }
        return await withCheckedContinuation { continuation in
            context.open(url) { accepted in
                continuation.resume(returning: accepted)
            }
        }
    }

    private func completeRequest() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}
