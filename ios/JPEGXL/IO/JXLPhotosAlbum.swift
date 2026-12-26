// SPDX-License-Identifier: MIT
import Foundation
import Photos

public enum JXLPhotosAlbum {
    public static let title = "JPEG XL"
    static let defaultsKey = "jxl.photos.fileIntoJPEGXLAlbum"

    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: defaultsKey)
    }

    public static func setOn(_ on: Bool, _ defaults: UserDefaults = .standard) {
        defaults.set(on, forKey: defaultsKey)
    }

    public static func shouldFile(isOn: Bool, isJPEGXL: Bool, access: PHAuthorizationStatus) -> Bool {
        isOn && isJPEGXL && access == .authorized
    }

    public static func existingAlbumIdentifier() -> String? {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "localizedTitle == %@", title)
        options.fetchLimit = 1
        return PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: options)
            .firstObject?.localIdentifier
    }

    static func file(_ placeholder: PHObjectPlaceholder, intoAlbumWithIdentifier identifier: String?) {
        let existing = identifier.flatMap {
            PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [$0], options: nil).firstObject
        }
        if let existing, let change = PHAssetCollectionChangeRequest(for: existing) {
            change.addAssets([placeholder] as NSArray)
        } else {
            let creation = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: title)
            creation.addAssets([placeholder] as NSArray)
        }
    }
}
