// SPDX-License-Identifier: MIT
// The JPEG XL album: an off-by-default switch, tucked away in Settings, that files every saved JPEG XL into a "JPEG XL"
// album in Photos (his words 9 Dec 14:05: "an off by default switch hidden away people can choose to turn on if they want
// an automatic jxl album"). Making an album needs full Photos access; saving alone needs add-only, so turning the switch
// on asks for full access, and without it a save still goes into Photos, outside the album.
import Foundation
import Photos

public enum JXLPhotosAlbum {
    /// The album's name in Photos.
    public static let title = "JPEG XL"
    static let defaultsKey = "jxl.photos.fileIntoJPEGXLAlbum"

    /// Off until the person turns it on.
    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: defaultsKey)
    }

    public static func setOn(_ on: Bool, _ defaults: UserDefaults = .standard) {
        defaults.set(on, forKey: defaultsKey)
    }

    /// A save is filed into the album when the switch is on, the file is JPEG XL (or a DNG with JPEG XL inside), and
    /// Photos gave full access, which making or reading the album needs.
    public static func shouldFile(isOn: Bool, isJPEGXL: Bool, access: PHAuthorizationStatus) -> Bool {
        isOn && isJPEGXL && access == .authorized
    }

    /// The local identifier of the person's "JPEG XL" album, if it exists.
    public static func existingAlbumIdentifier() -> String? {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "localizedTitle == %@", title)
        options.fetchLimit = 1
        return PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: options)
            .firstObject?.localIdentifier
    }

    /// Inside a Photos change block: adds the new asset to the "JPEG XL" album, making the album the first time.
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
