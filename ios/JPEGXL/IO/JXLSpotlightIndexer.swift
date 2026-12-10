// SPDX-License-Identifier: MIT
// Indexes converted `.jxl` files in CoreSpotlight (`CSSearchableIndex`) with image dimensions,
// byte size, creation date, and GPS coordinates so converted files surface in system Spotlight.
import CoreLocation
import CoreSpotlight
import Foundation
import UniformTypeIdentifiers

public enum JXLSpotlightIndexer {
    public static let domainIdentifier = "app.jpegxl.converted"

    public static func indexJPEGXLFile(
        at fileURL: URL,
        byteCount: Int,
        header: JXLHeaderInfo? = nil,
        creationDate: Date? = nil,
        location: CLLocation? = nil,
        index: CSSearchableIndex = .default()
    ) {
        guard CSSearchableIndex.isIndexingAvailable() else { return }
        let attributes = makeAttributeSet(
            fileURL: fileURL,
            byteCount: byteCount,
            header: header,
            creationDate: creationDate,
            location: location
        )
        let item = CSSearchableItem(
            uniqueIdentifier: fileURL.standardizedFileURL.path,
            domainIdentifier: domainIdentifier,
            attributeSet: attributes
        )
        index.indexSearchableItems([item], completionHandler: nil)
    }

    public static func makeAttributeSet(
        fileURL: URL,
        byteCount: Int,
        header: JXLHeaderInfo? = nil,
        creationDate: Date? = nil,
        location: CLLocation? = nil
    ) -> CSSearchableItemAttributeSet {
        let attrs = CSSearchableItemAttributeSet(contentType: JXLUTType.jpegXL)
        let name = fileURL.lastPathComponent
        attrs.title = (name as NSString).deletingPathExtension
        attrs.displayName = name
        attrs.contentURL = fileURL
        attrs.fileSize = NSNumber(value: byteCount)
        attrs.contentCreationDate = creationDate ?? Date()
        attrs.kind = "JPEG XL Image"

        if let header {
            attrs.pixelWidth = NSNumber(value: header.width)
            attrs.pixelHeight = NSNumber(value: header.height)
            attrs.pixelCount = NSNumber(value: header.width * header.height)
            attrs.bitsPerSample = NSNumber(value: header.bitDepth)
            attrs.hasAlphaChannel = NSNumber(value: header.hasAlpha)
            var keywords = ["JPEG XL", "JXL"]
            if header.hasJPEGReconstruction {
                keywords.append("Lossless JPEG")
            }
            attrs.keywords = keywords
        }
        if let location {
            attrs.latitude = NSNumber(value: location.coordinate.latitude)
            attrs.longitude = NSNumber(value: location.coordinate.longitude)
            attrs.altitude = NSNumber(value: location.altitude)
        }
        return attrs
    }

    public static func removeIndexedFile(at fileURL: URL, index: CSSearchableIndex = .default()) {
        guard CSSearchableIndex.isIndexingAvailable() else { return }
        index.deleteSearchableItems(withIdentifiers: [fileURL.standardizedFileURL.path], completionHandler: nil)
    }
}
