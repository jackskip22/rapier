// SPDX-License-Identifier: MIT
import CoreLocation
import CryptoKit
import Foundation
import ImageIO
import Photos
import Synchronization
import UniformTypeIdentifiers

struct RealPhotoError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

struct RealPhoto {
    let kind: String
    let identifier: String
    let file: URL
    let mustOffer: Bool
}

@MainActor
struct RealPhotoKinds {
    private struct Source {
        let url: String
        let md5: String

        init(_ url: String, md5: String) {
            self.url = url
            self.md5 = md5
        }

        init(osxphotos path: String, md5: String) {
            self.init("https://raw.githubusercontent.com/RhetTbull/osxphotos/14a3962236571c999375d0440fc865d61e79cc48/tests/" + path, md5: md5)
        }

        static let jpeg = Source(osxphotos: "Test-Cloud-10.14.6.photoslibrary/Masters/2020/01/05/20200105-204141/IMG_0003.JPG", md5: "51d3be7255bdcf1c5d613d70e2badd80")
        static let anotherJPEG = Source(osxphotos: "Test-Cloud-10.14.6.photoslibrary/Masters/2020/01/05/20200105-210423/IMG_0006.JPG", md5: "2db5c44b8f39d11d9798a22a1696ced1")
        static let caption = Source(osxphotos: "test-images/IMG_4179.jpeg", md5: "809dc491218c10be0246bc8444ee971d")
        static let place = Source(osxphotos: "Test-Live-15.7.2.photoslibrary/originals/1/139C21B9-4E28-486C-A168-A870459146C5.jpeg", md5: "5bc4dd217b766b043f664d3670678078")
        static let heic = Source(osxphotos: "Test-10.14.6.photoslibrary/Masters/2020/10/05/20201005-041653/IMG_3092.heic", md5: "cae7130e5e6cd0c102bed8fe3c1b5743")
        static let otherCamera = Source("https://zenodo.org/api/records/13623651/files/FabriciusFr_Stambog_KB_Thott555oktav_Image16_2024-08-23.heic/content", md5: "333151ff9018307e2fe1084df577b30d")
        static let hdrOld = Source("https://zenodo.org/api/records/13743494/files/IMG_6750.HEIC/content", md5: "70bfe48d5658db0fbea568b0666a30d2")
        static let hdrNew = Source("https://zenodo.org/api/records/24722544/files/2026-11-13_15_CdTe_Red_80T_pots01-06.heic/content", md5: "f845dd72ccf68ec8d976a9d0e4479d93")
        static let portrait = Source(osxphotos: "test-images/media_types/IMG_5747.HEIC", md5: "8496012f298b847b2d355f2ca3431b44")
        static let live = Source(osxphotos: "test-images/media_types/IMG_4347.HEIC", md5: "18712f32d4430a4f29f8aff8a889f8e5")
        static let liveVideo = Source(osxphotos: "test-images/media_types/IMG_4347.mov", md5: "de82a85a35479bb9febc295356e2674f")
        static let burst = [
            Source(osxphotos: "Test-Media-Types-15.7.2.photoslibrary/originals/B/BB0F9F05-D186-4D43-9903-A4AD7A1BC8B0.jpeg", md5: "a5c45eda8861d39238890a502e6f8ec5"),
            Source(osxphotos: "Test-Media-Types-15.7.2.photoslibrary/originals/D/D87BFE7E-A479-4ECD-98E8-1A8D06EF607E.jpeg", md5: "675e9fedbf8a44626c75e8dae873c182"),
            Source(osxphotos: "Test-Media-Types-15.7.2.photoslibrary/originals/7/79D1A1A5-B1EA-41D1-83B1-C71F001E6D49.jpeg", md5: "4439a0951b7e7a059e60d257f1ace096"),
            Source(osxphotos: "Test-Media-Types-15.7.2.photoslibrary/originals/7/7B85B835-AB73-46B1-8840-6BA63FB2D9DD.jpeg", md5: "1d39f380dbaf924568c916d71024057f"),
        ]
        static let proRAW = Source("https://raw.pixls.us/getfile.php/4264/nice/Apple%20-%20iPhone%2012%20Pro%20-%208bit%20(4:3).DNG", md5: "2778b4f1c7b920906b29bce971aab331")
        static let edited = Source(osxphotos: "test-images/IMG_1853.HEIC", md5: "7fa621e69ff51ad5fe34e735606e030a")
        static let edit = Source(osxphotos: "test-images/IMG_1853.AAE", md5: "0ce5851972823f6e231e7eb41d4d93e2")
        static let editedLook = Source(osxphotos: "test-images/IMG_E1853.heic", md5: "40c4c544906f7a208988c3ffd78c4464")
        static let screenshot = Source(osxphotos: "Test-Media-Types-15.7.2.photoslibrary/originals/A/A344F711-313A-4D64-AA6D-108013A43DD4.png", md5: "6957faf795f257f43622d364e955c69c")
        static let panorama = Source(osxphotos: "test-images/media_types/IMG_2226.HEIC", md5: "4536c95f52944f1cefd980d9e5a24359")
    }

    let scratch: URL

    init() throws {
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent("real-photos-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    }

    func plainAndHDR() async throws -> (plain: URL, hdr: URL) {
        (try await download(.live, as: "plain-file.heic"), try await download(.hdrOld, as: "hdr-file.heic"))
    }

    func insertAll() async throws -> (photos: [RealPhoto], notMade: [String]) {
        var rows: [RealPhoto] = []
        var notMade: [String] = []
        func add(_ kind: String, mustOffer: Bool, _ make: () async throws -> (URL, String)) async {
            do {
                let (file, identifier) = try await make()
                rows.append(RealPhoto(kind: kind, identifier: identifier, file: file, mustOffer: mustOffer))
            } catch {
                notMade.append("\(kind): \(error)")
            }
        }
        func add(_ kind: String, mustOffer: Bool, _ source: Source, as name: String) async {
            await add(kind, mustOffer: mustOffer) {
                let file = try await download(source, as: name)
                return (file, try await insert([(.photo, file)]))
            }
        }
        await add("JPEG", mustOffer: true, .jpeg, as: "plain.jpg")
        await add("JPEG with a caption, a title, keywords and a place", mustOffer: true, .caption, as: "caption.jpg")
        await add("JPEG with a place", mustOffer: true, .place, as: "place.jpg")
        await add("JPEG taken long ago", mustOffer: false) {
            let file = try await download(.jpeg, as: "long-ago.jpg")
            return (file, try await insert([(.photo, file)], keepsItsDate: true))
        }
        await add("HEIC", mustOffer: true, .heic, as: "plain.heic")
        await add("HEIC by another camera app, marked Portrait", mustOffer: false, .otherCamera, as: "other-camera.heic")
        await add("HEIC with a caption", mustOffer: true) {
            let file = try copy(of: try await download(.heic, as: "to-caption.heic"), name: "caption.heic") { metadata in
                CGImageMetadataSetValueWithPath(metadata, nil, "dc:description" as CFString, "At the lake, 12 été" as CFString)
            }
            return (file, try await insert([(.photo, file)]))
        }
        await add("HEIC with a place, HDR in the maker notes", mustOffer: false, .hdrOld, as: "hdr-12-mini.heic")
        await add("HEIC, HDR beside the map", mustOffer: false, .hdrNew, as: "hdr-17-pro-max.heic")
        await add("Portrait with depth", mustOffer: false, .portrait, as: "portrait.heic")
        await add("Live Photo", mustOffer: true) {
            let photo = try await insertLivePhoto()
            return (photo.file, photo.identifier)
        }
        var burst: [String] = []
        for (index, source) in Source.burst.enumerated() {
            await add("Burst, picture \(index + 1) of \(Source.burst.count)", mustOffer: false) {
                let file = try await download(source, as: "burst-\(index + 1).jpg")
                let identifier = try await insert([(.photo, file)])
                burst.append(identifier)
                return (file, identifier)
            }
        }
        if let alone = try burst.first(where: { try asset($0).burstIdentifier == nil }) {
            notMade.append("Burst: Photos holds \(alone) as a picture of its own")
        }
        await add("ProRAW", mustOffer: true, .proRAW, as: "proraw.dng")
        await add("Edited, its original beneath", mustOffer: false) {
            let file = try await download(.edited, as: "edited.heic")
            let identifier = try await insert([
                (.photo, file),
                (.adjustmentData, try await download(.edit, as: "Adjustments.plist")),
                (.fullSizePhoto, try await download(.editedLook, as: "FullSizeRender.heic")),
            ])
            guard try resources(of: identifier).contains(.adjustmentData) else { throw RealPhotoError("Photos kept no edit") }
            return (file, identifier)
        }
        await add("Screenshot", mustOffer: true, .screenshot, as: "screenshot.png")
        await add("Panorama", mustOffer: true, .panorama, as: "panorama.heic")
        return (rows, notMade)
    }

    func insertLivePhoto() async throws -> RealPhoto {
        let still = try await download(.live, as: "live.heic")
        let identifier = try await insert([(.photo, still), (.pairedVideo, try await download(.liveVideo, as: "live.mov"))])
        guard try resources(of: identifier).contains(.pairedVideo) else { throw RealPhotoError("Photos kept no moving picture") }
        try await PHPhotoLibrary.shared().performChanges { @Sendable in
            guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject else { return }
            let change = PHAssetChangeRequest(for: asset)
            change.isFavorite = true
            change.location = CLLocation(latitude: -31.95, longitude: 115.86)
            PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: "Live").addAssets([asset] as NSArray)
        }
        return RealPhoto(kind: "Live Photo", identifier: identifier, file: still, mustOffer: true)
    }

    func insertEnlarged(width: Int, height: Int, border: Int = 0) async throws -> RealPhoto {
        let still = try unwrap(CGImageSourceCreateImageAtIndex(try read(try await download(.live, as: "to-enlarge.heic")), 0, nil))
        let context = try unwrap(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: try unwrap(CGColorSpace(name: CGColorSpace.displayP3)), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        context.interpolationQuality = .high
        let whole = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        context.fill(whole)
        context.draw(still, in: whole.insetBy(dx: CGFloat(border), dy: CGFloat(border)))
        let type: UTType = border > 0 ? .png : .heic
        let file = scratch.appendingPathComponent("large-\(width).\(border > 0 ? "png" : "heic")")
        let destination = try unwrap(CGImageDestinationCreateWithURL(file as CFURL, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, try unwrap(context.makeImage()), [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw RealPhotoError("iOS wrote no picture of \(width) by \(height)") }
        return RealPhoto(kind: "\(width) by \(height)\(border > 0 ? ", black border" : "")", identifier: try await insert([(.photo, file)]), file: file, mustOffer: true)
    }

    static func parts(of identifier: String) async throws -> [Int: String] {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: everyPicture).firstObject else { return [:] }
        var sums: [Int: String] = [:]
        for part in PHAssetResource.assetResources(for: asset) {
            let sum = Mutex(Insecure.MD5())
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
                PHAssetResourceManager.default().requestData(for: part, options: nil) { @Sendable data in
                    sum.withLock { $0.update(data: data) }
                } completionHandler: { @Sendable error in
                    if let error { done.resume(throwing: error) } else { done.resume() }
                }
            }
            sums[part.type.rawValue] = sum.withLock { $0.finalize().map { String(format: "%02x", $0) }.joined() }
        }
        return sums
    }

    func insertAnotherJPEG() async throws -> RealPhoto {
        let file = try await download(.anotherJPEG, as: "another.jpg")
        return RealPhoto(kind: "Another JPEG", identifier: try await insert([(.photo, file)]), file: file, mustOffer: true)
    }

    func edit(_ photo: RealPhoto) async throws {
        let asset = try asset(photo.identifier)
        let input = try await withCheckedThrowingContinuation { (done: CheckedContinuation<UncheckedInput, any Error>) in
            asset.requestContentEditingInput(with: nil) { input, _ in
                if let input { done.resume(returning: UncheckedInput(input)) } else { done.resume(throwing: RealPhotoError("Photos gave nothing to edit")) }
            }
        }.input
        let output = PHContentEditingOutput(contentEditingInput: input)
        output.adjustmentData = PHAdjustmentData(formatIdentifier: "app.jpegxl.tests.edit", formatVersion: "1", data: Data("other picture".utf8))
        try Data(contentsOf: try await download(.anotherJPEG, as: "edit.jpg")).write(to: output.renderedContentURL)
        let edited = UncheckedOutput(output)
        let identifier = photo.identifier
        try await PHPhotoLibrary.shared().performChanges { @Sendable in
            guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject else { return }
            PHAssetChangeRequest(for: asset).contentEditingOutput = edited.output
        }
        guard try resources(of: identifier).contains(.adjustmentData) else { throw RealPhotoError("Photos kept no edit") }
    }

    private struct UncheckedInput: @unchecked Sendable {
        let input: PHContentEditingInput
        init(_ input: PHContentEditingInput) { self.input = input }
    }
    private struct UncheckedOutput: @unchecked Sendable {
        let output: PHContentEditingOutput
        init(_ output: PHContentEditingOutput) { self.output = output }
    }

    static var everyPicture: PHFetchOptions {
        let options = PHFetchOptions()
        options.includeAllBurstAssets = true
        return options
    }

    static func libraryLine(_ identifier: String) -> String {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: everyPicture).firstObject else { return "no such photo" }
        var albums: [String] = []
        PHAssetCollection.fetchAssetCollectionsContaining(asset, with: .album, options: nil).enumerateObjects { album, _, _ in
            albums.append(album.localizedTitle ?? "?")
        }
        let place = asset.location.map { String(format: "%.4f %.4f", $0.coordinate.latitude, $0.coordinate.longitude) } ?? "none"
        return "date \(asset.creationDate?.timeIntervalSince1970.rounded() ?? 0), place \(place), favorite \(asset.isFavorite), albums \(albums.sorted()), \(asset.pixelWidth)x\(asset.pixelHeight)"
    }

    private func asset(_ identifier: String) throws -> PHAsset {
        try unwrap(PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: Self.everyPicture).firstObject)
    }

    private func resources(of identifier: String) throws -> [PHAssetResourceType] {
        PHAssetResource.assetResources(for: try asset(identifier)).map(\.type)
    }

    private func unwrap<Value>(_ value: Value?) throws -> Value {
        guard let value else { throw RealPhotoError("nothing where a value was needed") }
        return value
    }

    private func download(_ source: Source, as name: String) async throws -> URL {
        var request = URLRequest(url: try unwrap(URL(string: source.url)))
        request.timeoutInterval = 180
        func fetch() async -> Data? {
            guard let data = try? await URLSession.shared.data(for: request).0 else { return nil }
            return Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined() == source.md5 ? data : nil
        }
        var answer = await fetch()
        for _ in 0..<3 where answer == nil {
            try await Task.sleep(for: .seconds(30))
            answer = await fetch()
        }
        guard let data = answer else { throw RealPhotoError("\(name) did not come as it was in four tries") }
        let file = scratch.appendingPathComponent(name)
        try data.write(to: file)
        return file
    }

    private func read(_ file: URL) throws -> CGImageSource {
        try unwrap(CGImageSourceCreateWithURL(file as CFURL, nil))
    }

    private func copy(of file: URL, name: String, _ change: (CGMutableImageMetadata) -> Bool) throws -> URL {
        let source = try read(file)
        let metadata = try unwrap(CGImageSourceCopyMetadataAtIndex(source, 0, nil).flatMap(CGImageMetadataCreateMutableCopy))
        guard change(metadata) else { throw RealPhotoError("\(name): the tag was refused") }
        let target = scratch.appendingPathComponent(name)
        let destination = try unwrap(CGImageDestinationCreateWithURL(target as CFURL, UTType.heic.identifier as CFString, 1, nil))
        var error: Unmanaged<CFError>?
        guard CGImageDestinationCopyImageSource(destination, source, [kCGImageDestinationMetadata: metadata] as CFDictionary, &error) else {
            throw RealPhotoError("Could not write \(name): \(error.map { "\($0.takeRetainedValue())" } ?? "no reason")")
        }
        return target
    }

    func cutShort() async throws -> [(kind: String, file: URL, identifier: String?)] {
        var made: [(String, URL, String?)] = []
        for (source, name) in [(Source.jpeg, "jpg"), (.heic, "heic"), (.screenshot, "png")] {
            let whole = try Data(contentsOf: try await download(source, as: "whole.\(name)"))
            for percent in [98, 90, 50] {
                let file = scratch.appendingPathComponent("cut-\(percent).\(name)")
                try whole.prefix(whole.count * percent / 100).write(to: file)
                made.append(("\(name) cut at \(percent)%", file, try? await insert([(.photo, file)])))
            }
        }
        for (source, name) in [(Source.jpeg, "jpg"), (.heic, "heic"), (.screenshot, "png")] {
            var holed = try Data(contentsOf: try await download(source, as: "holed.\(name)"))
            holed.replaceSubrange(holed.count / 2..<holed.count / 2 + 20_000, with: Data(count: 20_000))
            let file = scratch.appendingPathComponent("damaged.\(name)")
            try holed.write(to: file)
            made.append(("\(name) damaged in the middle", file, try? await insert([(.photo, file)])))
        }
        return made
    }

    func insert(_ files: [(PHAssetResourceType, URL)], keepsItsDate: Bool = false) async throws -> String {
        let made = Mutex<String?>(nil)
        try await PHPhotoLibrary.shared().performChanges { @Sendable in
            let request = PHAssetCreationRequest.forAsset()
            if !keepsItsDate { request.creationDate = Date() }
            for (type, file) in files { request.addResource(with: type, fileURL: file, options: nil) }
            let identifier = request.placeholderForCreatedAsset?.localIdentifier
            made.withLock { $0 = identifier }
        }
        return try unwrap(made.withLock { $0 })
    }
}
