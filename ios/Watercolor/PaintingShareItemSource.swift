// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import LinkPresentation
import UIKit

final class PaintingShareItemSource: NSObject, UIActivityItemSource, @unchecked Sendable {
    let fileURL: URL
    let title: String
    private let previewImage: UIImage?

    init(fileURL: URL, title: String, previewImage: UIImage? = nil) {
        self.fileURL = fileURL
        self.title = title
        self.previewImage = previewImage
        super.init()
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        fileURL
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        itemForActivityType activityType: UIActivity.ActivityType?
    ) -> Any? {
        fileURL
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        subjectForActivityType activityType: UIActivity.ActivityType?
    ) -> String {
        title
    }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.title = title
        metadata.originalURL = fileURL
        if let previewImage {
            let provider = NSItemProvider(object: previewImage)
            metadata.iconProvider = provider
            metadata.imageProvider = provider
        }
        return metadata
    }
}
