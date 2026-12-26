// SPDX-License-Identifier: MIT
import Foundation
import ImageIO
import Photos
import Synchronization
import UIKit
import XCTest
@testable import JPEGXL

@MainActor
final class JPEGXLRealPhotosTests: XCTestCase {
    private let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("real-photos-\(UUID().uuidString)", isDirectory: true)

    func testAnOriginalIsOfferedOnlyWhereTheNewFileHoldsEverything() async throws {
        try XCTSkipUnless(PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized, "Photos access is given by ios-ci.sh")
        executionTimeAllowance = 3_600
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let suiteName = "app.jpegxl.real.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: scratch)
        }

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        let library = WatchedPhotos()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: JXLEngine.shared, storageDirectory: scratch.appendingPathComponent("queue")),
            engine: JXLEngine.shared,
            photoBackend: library,
            userDefaults: defaults,
            storageDirectory: scratch.appendingPathComponent("auto", isDirectory: true),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: scratch.appendingPathComponent("registry.json"))
        )
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }
        let (rows, notMade) = try await kinds.insertAll()
        await converter.onAppDidBecomeActive()

        let offered = library.offered
        var table = "TABLE | kind | original | in the new file | not in it\n"
        for row in rows {
            let isOffered = offered.contains(row.identifier)
            let parts = Self.parts(of: row.file, asset: row.identifier)
            guard let saved = library.saved(from: row.identifier) else {
                table += "TABLE | \(row.kind) | \(isOffered ? "OFFERED" : "kept"), not converted | - | \(parts.joined(separator: ", "))"
                table += converter.lastFailureByOriginalID[row.identifier].map { " | \($0)\n" } ?? "\n"
                XCTAssertFalse(isOffered, "\(row.kind): offered without a new file")
                if row.mustOffer { XCTFail("\(row.kind): not converted") }
                continue
            }
            let held = Self.boxes(of: saved)
            let clock = ContinuousClock()
            var apart: Double?
            var inside: Double?
            let both = clock.measure { apart = JXLSecondLook.apart(original: row.file, stored: saved) }
            var new: UIImage?
            let witness = clock.measure {
                new = JXLDNGConverter.isJXLEncodedDNG(saved) ? JXLSecondLook.smallPicture(of: saved) : UIImage(data: saved)
                inside = JXLSecondLook.worst(JXLSecondLook.embeddedPicture(in: row.file), new, side: 128)
            }
            let own = JXLSecondLook.worst(await library.ownPicture(localIdentifier: row.identifier), new, side: 128)
            func shown(_ value: Double?) -> String { value.map { String(format: "%.1f", $0) } ?? "none" }
            let size = JXLSignature.isDNG(saved) ? "raw" : "\((Self.pixels(of: row.file) + 500_000) / 1_000_000) megapixels"
            table += "TABLE | \(row.kind) | second look | \(size) | iOS reads both, worst spot \(shown(apart)) of \(UIImage(contentsOfFile: row.file.path).map { JXLSecondLook.limit(for: $0) } ?? 5), \(both) | "
                + "small picture inside \(shown(inside)) of \(JXLSecondLook.witnessLimit), \(witness) | Photos' own \(shown(own))\n"
            if JXLSignature.isDNG(saved) {
                var damaged = saved
                damaged.replaceSubrange(damaged.count / 2..<damaged.count / 2 + 400_000, with: Data(count: 400_000))
                let seen = JXLSecondLook.apart(original: row.file, stored: damaged)
                table += "TABLE | \(row.kind) | second look | with a hole in the new raw: \(shown(seen))\n"
                XCTAssertFalse(JXLSecondLook.looksTheSame(original: row.file, stored: damaged), "\(row.kind): a damaged raw passes")
            }
            table += "TABLE | \(row.kind) | bytes | \(try Data(contentsOf: row.file).count) to \(saved.count)\n"
            let known = RealPhotoKinds.libraryLine(row.identifier)
            let knownNow = library.replacement(of: row.identifier).map(RealPhotoKinds.libraryLine) ?? "none"
            table += "TABLE | \(row.kind) | Photos knows | \(known)\n"
            XCTAssertEqual(known, knownNow, "\(row.kind): what Photos knows did not come over")
            var hasSameMovie = false
            if parts.contains("Photos: moving picture") {
                let before = try await library.movie(of: row.identifier, into: FileManager.default.temporaryDirectory)?.sha256
                let after = try await library.movie(of: XCTUnwrap(library.replacement(of: row.identifier)), into: FileManager.default.temporaryDirectory)?.sha256
                table += "TABLE | \(row.kind) | the new one is Live, with the same movie: \(before != nil && before == after)\n"
                XCTAssertNotNil(before, row.kind)
                XCTAssertEqual(before, after, row.kind)
                hasSameMovie = before != nil && before == after
            }
            let restoresExactly = held.contains("jbrd")
            var lost = restoresExactly || held.contains("DNG") ? [] : try XCTUnwrap(JXLCarriedMetadata.missing(of: row.file, in: saved, exceptPlace: false))
            let unseen = Self.unlikeInImageIO(row.file, saved)
            if restoresExactly { table += "TABLE | \(row.kind) | tags iOS does not show in the new file: \(unseen.count)\n" } else { lost += unseen }
            lost += parts.filter { part in
                !(part == "Photos: moving picture" && hasSameMovie) && !(part == "HDR map" && held.contains("jhgm")) && !(restoresExactly && !part.hasPrefix("Photos:")) && !held.contains("DNG")
            }
            table += "TABLE | \(row.kind) | \(isOffered ? "OFFERED" : "kept") | \(held.joined(separator: ", ")) | \(lost.isEmpty ? "nothing" : lost.joined(separator: ", "))\n"
            if !isOffered, let asset = PHAsset.fetchAssets(withLocalIdentifiers: [row.identifier], options: RealPhotoKinds.everyPicture).firstObject {
                let custody = try? await JXLPhotosService.inspectCurrentAssetCustody(asset: asset, into: kinds.scratch)
                table += "TABLE | \(row.kind) | kept because | library: \(custody?.qualificationFailureReason ?? "nothing") | "
                    + "more than its pixels: \(JXLImageAdmission.holdsMoreThanItsPixels(at: row.file)) | subtypes \(asset.mediaSubtypes.rawValue)\n"
            }
            if parts.contains("HDR map") {
                table += "TABLE | \(row.kind) | HDR iOS sees | original: \(Self.hdr(CGImageSourceCreateWithURL(row.file as CFURL, nil))), "
                    + "Photos \(Self.marked(row.identifier)) | new file: \(Self.hdr(CGImageSourceCreateWithData(saved as CFData, nil))), "
                    + "Photos \(library.replacement(of: row.identifier).map(Self.marked) ?? "none")\n"
            }
            if isOffered { XCTAssertEqual(lost, [], "\(row.kind): offered, but the new file does not hold everything") }
            XCTAssertEqual(isOffered, row.mustOffer, row.kind)
            if restoresExactly {
                let back = try await JXLEngine.shared.restoreJPEG(saved)
                XCTAssertEqual(back, try Data(contentsOf: row.file), "\(row.kind): the JPEG does not come back byte for byte")
            }
            if let failure = converter.lastFailureByOriginalID[row.identifier] {
                table += "TABLE | \(row.kind) | why | \(failure)\n"
                XCTFail("\(row.kind): the app refused its own file: \(failure)")
            }
            if parts.contains("HDR map") && !restoresExactly && !held.contains("DNG") { XCTAssertTrue(held.contains("jhgm"), "\(row.kind): the HDR is lost") }
        }
        table += "TABLE | the library's line | \(converter.summary.briefLine(deletesOriginals: true) ?? "nothing")\n"
        for line in notMade { table += "TABLE | NOT MADE | \(line)\n" }
        print(table)
        let attachment = XCTAttachment(string: table)
        attachment.name = "deleting-originals-table"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertEqual(notMade, [], "Kinds the simulator could not hold are not proven")
    }

    func testAPictureCutShortIsNeitherConvertedNorOffered() async throws {
        try XCTSkipUnless(PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized, "Photos access is given by ios-ci.sh")
        executionTimeAllowance = 1_800
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let suiteName = "app.jpegxl.cut.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: scratch)
        }
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = true
        prefs.effort = 5
        prefs.save(to: defaults)
        let library = WatchedPhotos()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: JXLEngine.shared, storageDirectory: scratch.appendingPathComponent("queue")),
            engine: JXLEngine.shared,
            photoBackend: library,
            userDefaults: defaults,
            storageDirectory: scratch.appendingPathComponent("auto", isDirectory: true),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: scratch.appendingPathComponent("registry.json"))
        )
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }
        let cut = try await kinds.cutShort()
        await converter.onAppDidBecomeActive()

        for item in cut {
            var fromFiles = ""
            do {
                let options = JXLAutoPhotoConverter.encodeOptions(for: .cameraPhoto, stagedURL: item.file, preferences: prefs)
                try await JXLEngine.shared.refuseBroken(at: item.file)
                let made = try await JXLEngine.shared.encodeFile(at: item.file, options: options)
                let check = try await JXLEngine.shared.verifyConvertedOutput(
                    sourceURL: item.file, encodedBytes: made.bytes, options: options, keptKind: made.kept,
                    achievedQuality: made.achievedQuality, measured: made.measured
                )
                fromFiles = "CONVERTED to \(made.bytes.count) bytes, \(made.width)x\(made.height), and its own check says \(check)"
                XCTFail("\(item.kind), from Files: \(fromFiles)")
            } catch { fromFiles = "refused: \(JXLUserErrorFormatter.plainMessage(for: error))" }
            var fromPhotos = "Photos would not take it"
            if let identifier = item.identifier {
                let isOffered = library.offered.contains(identifier)
                let isSaved = library.replacement(of: identifier) != nil
                fromPhotos = "\(isSaved ? "CONVERTED" : "not converted"), \(isOffered ? "OFFERED FOR DELETION" : "kept"), says \(converter.failureReason(forOriginalIdentifier: identifier) ?? "nothing")"
                XCTAssertFalse(isSaved, "\(item.kind), from Photos")
                XCTAssertFalse(isOffered, "\(item.kind), from Photos")
            }
            print("CUT | \(item.kind) | Files: \(fromFiles) | Photos: \(fromPhotos)")
        }
        print("CUT | the library's line | \(converter.summary.briefLine(deletesOriginals: true) ?? "nothing")")
    }

    func testTheChecksRefuseEveryKindOfDamage() async throws {
        executionTimeAllowance = 1_800
        let kinds = try RealPhotoKinds()
        defer { try? FileManager.default.removeItem(at: kinds.scratch) }
        let (plain, hdr) = try await kinds.plainAndHDR()
        let photo = try XCTUnwrap(UIImage(contentsOfFile: plain.path))
        XCTAssertEqual(photo.cgImage?.colorSpace?.isWideGamutRGB, true, "This photo has no wide color to lose")
        XCTAssertNotNil(JXLSecondLook.embeddedPicture(in: plain), "This photo has no small picture inside")
        let size = CGSize(width: photo.size.width * photo.scale, height: photo.size.height * photo.scale)
        let wide = CGColorSpace.displayP3

        func drawn(_ size: CGSize, _ space: CFString, _ draw: (CGContext) -> Void) throws -> UIImage {
            let context = try XCTUnwrap(CGContext(
                data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0,
                space: XCTUnwrap(CGColorSpace(name: space)), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
            context.translateBy(x: 0, y: size.height)
            context.scaleBy(x: 1, y: -1)
            UIGraphicsPushContext(context)
            defer { UIGraphicsPopContext() }
            draw(context)
            return UIImage(cgImage: try XCTUnwrap(context.makeImage()))
        }
        func file(_ name: String, _ picture: UIImage) throws -> URL {
            let url = kinds.scratch.appendingPathComponent("\(name).heic")
            let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, "public.heic" as CFString, 1, nil))
            CGImageDestinationAddImage(destination, try XCTUnwrap(picture.cgImage), [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            return url
        }
        func made(_ url: URL) async throws -> Data {
            try await JXLEngine.shared.encodeFile(at: url, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 5)).bytes
        }
        let all = CGRect(origin: .zero, size: size)
        func turned(_ angle: Double, _ size: CGSize) throws -> UIImage {
            try drawn(size, wide) { context in
                context.translateBy(x: size.width / 2, y: size.height / 2)
                context.rotate(by: angle)
                photo.draw(in: CGRect(x: -all.width / 2, y: -all.height / 2, width: all.width, height: all.height))
            }
        }
        func channel(_ color: UIColor, _ mode: CGBlendMode) throws -> UIImage {
            try drawn(size, wide) { context in
                photo.draw(in: all)
                context.setBlendMode(mode)
                color.setFill()
                context.fill(all)
            }
        }

        var table = "DAMAGE | the new file | both files, limit | the camera's own small picture, of \(JXLSecondLook.witnessLimit) | holds more than its pixels | offered\n"
        func judge(_ name: String, original: URL, new: Data, witness: Bool = true) -> Bool {
            let isSame = JXLSecondLook.looksTheSame(original: original, stored: new)
            let inside = JXLSecondLook.embeddedPicture(in: original)
            let agrees = JXLSecondLook.agrees(inside, UIImage(data: new))
            let holdsMore = JXLImageAdmission.holdsMoreThanItsPixels(at: original)
            let isOffered = isSame && (!witness || agrees == true) && !holdsMore
            func shown(_ value: Double?) -> String { value.map { String(format: "%.1f", $0) } ?? "nothing alike" }
            let limit = UIImage(contentsOfFile: original.path).map { JXLSecondLook.limit(for: $0) } ?? 5
            table += "DAMAGE | \(name) | \(shown(JXLSecondLook.apart(original: original, stored: new))), \(limit) | "
                + "\(shown(JXLSecondLook.worst(inside, UIImage(data: new), side: 128))) | \(holdsMore) | \(isOffered ? "YES" : "no")\n"
            return isOffered
        }

        let good = try await made(plain)
        XCTAssertTrue(judge("good", original: plain, new: good), "a good one is refused")
        let damages: [(String, UIImage)] = [
            ("a wrong quarter turn", try turned(.pi / 2, CGSize(width: size.height, height: size.width))),
            ("upside down", try turned(.pi, size)),
            ("no red", try channel(UIColor(displayP3Red: 0, green: 1, blue: 1, alpha: 1), .multiply)),
            ("red 24 too high", try channel(UIColor(displayP3Red: 24.0 / 255, green: 0, blue: 0, alpha: 1), .plusLighter)),
            ("the lower third missing", try drawn(size, wide) { context in
                photo.draw(in: all)
                UIColor.black.setFill()
                context.fill(CGRect(x: 0, y: size.height * 2 / 3, width: size.width, height: size.height / 3))
            }),
            ("wide color cut to sRGB", try drawn(size, CGColorSpace.sRGB) { _ in photo.draw(in: all) }),
        ]
        for (name, picture) in damages {
            let new = try await made(try file(name, picture))
            XCTAssertFalse(JXLSecondLook.looksTheSame(original: plain, stored: new), "\(name): both files look the same")
            XCTAssertFalse(judge(name, original: plain, new: new), "\(name): offered")
        }

        let vivid = try file("vivid", try drawn(size, wide) { context in
            photo.draw(in: all)
            UIColor(displayP3Red: 1, green: 0, blue: 0, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: size.width / 4, height: size.height / 4))
        })
        let narrow = try drawn(size, CGColorSpace.sRGB) { _ in UIImage(contentsOfFile: vivid.path)?.draw(in: all) }
        let goodVivid = try await made(vivid)
        XCTAssertTrue(judge("good, with a deep red", original: vivid, new: goodVivid, witness: false), "a good vivid one is refused")
        let cut = try await made(try file("cut", try drawn(size, wide) { _ in narrow.draw(in: all) }))
        XCTAssertFalse(judge("deep red cut, still called wide", original: vivid, new: cut, witness: false), "cut color is offered")

        let flat = try file("flat", try drawn(size, wide) { _ in UIImage(contentsOfFile: hdr.path)?.draw(in: all) })
        XCTAssertTrue(JXLImageAdmission.holdsMoreThanItsPixels(at: hdr))
        let withoutHDR = try await made(flat)
        XCTAssertFalse(judge("HDR lost", original: hdr, new: withoutHDR), "a photo without its HDR is offered")
        print(table)
    }

    func testTheSecondLookAtFortyEightMegapixels() async throws {
        try XCTSkipUnless(PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized, "Photos access is given by ios-ci.sh")
        executionTimeAllowance = 1_800
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("large-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kodim03", withExtension: "png", subdirectory: "Fixtures"))
        let photo = try XCTUnwrap(UIImage(contentsOfFile: url.path))
        func file(_ name: String, _ size: CGSize, block: Bool) throws -> URL {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let picture = try XCTUnwrap(UIGraphicsImageRenderer(size: size, format: format).image { context in
                photo.draw(in: CGRect(origin: .zero, size: size))
                UIColor.gray.setFill()
                if block { context.fill(CGRect(x: 0, y: 0, width: 64, height: 64)) }
            }.cgImage)
            let file = folder.appendingPathComponent(name)
            let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.heic" as CFString, 1, nil))
            CGImageDestinationAddImage(destination, picture, nil)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            return file
        }
        for (name, size) in [("12", CGSize(width: 4_032, height: 3_024)), ("48", CGSize(width: 8_064, height: 6_048))] {
            let whole = try file("\(name).heic", size, block: false)
            let clock = ContinuousClock()
            let options = JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 7)
            let began = clock.now
            let made = try await JXLEngine.shared.encodeFile(at: whole, options: options)
            let encoded = clock.now
            _ = try await JXLEngine.shared.verifyConvertedOutput(sourceURL: whole, encodedBytes: made.bytes, options: options, keptKind: made.kept, achievedQuality: made.achievedQuality, measured: made.measured)
            let checked = clock.now
            let apart = JXLSecondLook.apart(original: whole, stored: made.bytes)
            XCTAssertNotEqual(JXLSecondLook.agrees(JXLSecondLook.embeddedPicture(in: whole), UIImage(data: made.bytes)), false, name)
            let looked = clock.now
            let share = 100 * ((looked - checked) / (checked - began))
            let blocked = JXLSecondLook.apart(original: try file("\(name)-block.heic", size, block: true), stored: made.bytes)
            print("LOOK | \(name) megapixels | conversion \(encoded - began), older check \(checked - encoded), second look \(looked - checked), \(String(format: "%.1f", share)) percent more | worst spot \(apart ?? -1), with a gray block of 64 \(blocked ?? -1)")
            let limit = JXLSecondLook.limit(for: try XCTUnwrap(UIImage(contentsOfFile: whole.path)))
            XCTAssertLessThanOrEqual(try XCTUnwrap(apart), limit)
            XCTAssertGreaterThan(try XCTUnwrap(blocked), limit)
        }
    }

    private static func pixels(of file: URL) -> Int {
        let all = CGImageSourceCreateWithURL(file as CFURL, nil).flatMap { CGImageSourceCopyPropertiesAtIndex($0, CGImageSourceGetPrimaryImageIndex($0), nil) } as? [CFString: Any]
        return (all?[kCGImagePropertyPixelWidth] as? Int ?? 0) * (all?[kCGImagePropertyPixelHeight] as? Int ?? 0)
    }


    private static func parts(of file: URL, asset identifier: String?) -> [String] {
        var parts: [String] = []
        if let source = CGImageSourceCreateWithURL(file as CFURL, nil) {
            let index = CGImageSourceGetPrimaryImageIndex(source)
            for (name, type) in [
                ("HDR map", kCGImageAuxiliaryDataTypeHDRGainMap), ("depth", kCGImageAuxiliaryDataTypeDepth),
                ("disparity", kCGImageAuxiliaryDataTypeDisparity), ("portrait matte", kCGImageAuxiliaryDataTypePortraitEffectsMatte),
                ("sky matte", kCGImageAuxiliaryDataTypeSemanticSegmentationSkyMatte), ("skin matte", kCGImageAuxiliaryDataTypeSemanticSegmentationSkinMatte),
            ] where CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, index, type) != nil {
                parts.append(name)
            }
        }
        if let identifier, let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: RealPhotoKinds.everyPicture).firstObject {
            if asset.burstIdentifier != nil { parts.append("Photos: the rest of the burst") }
            let resources = PHAssetResource.assetResources(for: asset)
            if resources.contains(where: { $0.type == .pairedVideo }) { parts.append("Photos: moving picture") }
            if resources.contains(where: { $0.type == .adjustmentData }) { parts.append("Photos: the edit and the picture beneath it") }
        }
        return parts
    }

    private static func hdr(_ source: CGImageSource?) -> String {
        guard let source else { return "unreadable" }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        let maps = [("Apple", kCGImageAuxiliaryDataTypeHDRGainMap), ("ISO", kCGImageAuxiliaryDataTypeISOGainMap)]
            .filter { CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, index, $0.1) != nil }.map(\.0)
        let options = [kCGImageSourceDecodeRequest: kCGImageSourceDecodeToHDR] as CFDictionary
        let headroom = CGImageSourceCreateImageAtIndex(source, index, options)?.contentHeadroom ?? -1
        return "headroom \(headroom), maps \(maps.isEmpty ? "none" : maps.joined(separator: " and "))"
    }

    private static func marked(_ identifier: String) -> String {
        let asset = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: RealPhotoKinds.everyPicture).firstObject
        return asset.map { $0.mediaSubtypes.contains(.photoHDR) ? "says HDR" : "does not say HDR" } ?? "has no such photo"
    }

    private static func boxes(of file: Data) -> [String] {
        if JXLSignature.isDNG(file) { return ["DNG"] }
        guard file.starts(with: JXLSignature.containerMagic) else { return ["bare codestream"] }
        var names: [String] = []
        var at = 0
        while at + 8 <= file.count {
            let size = file.subdata(in: at..<at + 4).reduce(0) { $0 << 8 | Int($1) }
            let name = String(decoding: file.subdata(in: at + 4..<at + 8), as: UTF8.self)
            if !["JXL ", "ftyp", "jxlc", "jxlp", "jxll"].contains(name) { names.append(name.trimmingCharacters(in: .whitespaces)) }
            if size < 8 { break }
            at += size
        }
        return names.isEmpty ? ["only the picture"] : names
    }

    private static func unlikeInImageIO(_ original: URL, _ saved: Data) -> [String] {
        func read(_ source: CGImageSource?) -> [String: [String: Any]] {
            guard let source, let all = CGImageSourceCopyPropertiesAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), nil) as? [String: Any] else { return [:] }
            return all.compactMapValues { $0 as? [String: Any] }
        }
        let before = read(CGImageSourceCreateWithURL(original as CFURL, nil))
        let after = read(CGImageSourceCreateWithData(saved as CFData, nil))
        let layout: Set<String> = ["PixelXDimension", "PixelYDimension", "ColorSpace", "ComponentsConfiguration", "Orientation", "TileWidth", "TileLength", "XResolution", "YResolution", "ResolutionUnit", "PhotometricInterpretation", "Compression"]
        var unlike: [String] = []
        for group in ["{Exif}", "{TIFF}", "{GPS}", "{IPTC}", "{MakerApple}"] {
            for (key, value) in before[group] ?? [:] where !layout.contains(key) {
                guard let now = after[group]?[key] else { unlike.append("iOS: \(group)\(key)"); continue }
                if let a = value as? Double, let b = now as? Double, abs(a - b) <= 1e-6 * max(1, abs(a)) { continue }
                if !(value as AnyObject).isEqual(now) { unlike.append("iOS: \(group)\(key) differs") }
            }
        }
        return unlike.sorted()
    }
}

private final class WatchedPhotos: JXLAutoPhotoLibraryBackend {
    private let live = LiveAutoPhotoLibraryBackend()
    private let state = Mutex<(offered: Set<String>, saved: [String: String], bytes: [String: Data])>(([], [:], [:]))

    var offered: Set<String> { state.withLock { $0.offered } }

    func saved(from original: String) -> Data? { state.withLock { state in state.saved[original].flatMap { state.bytes[$0] } } }

    func replacement(of original: String) -> String? { state.withLock { $0.saved[original] } }

    func authorizationStatus() -> PHAuthorizationStatus { live.authorizationStatus() }
    func requestReadWriteAuthorization() async -> PHAuthorizationStatus { await live.requestReadWriteAuthorization() }
    func currentChangeTokenData() -> Data? { live.currentChangeTokenData() }
    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch { try live.fetchChanges(since: tokenData) }
    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset? {
        try await live.inspectInsertedAsset(localIdentifier: localIdentifier, into: stagingDirectory)
    }
    func assetExists(localIdentifier: String) async -> Bool { await live.assetExists(localIdentifier: localIdentifier) }
    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody { try await live.currentCustody(localIdentifier: localIdentifier) }
    func saveNewJPEGXLAsset(fileURL: URL, preferredFilename: String, metadata: JXLAssetMetadata, removeLocation: Bool, movie: URL?) async throws -> String {
        let identifier = try await live.saveNewJPEGXLAsset(fileURL: fileURL, preferredFilename: preferredFilename, metadata: metadata, removeLocation: removeLocation, movie: movie)
        if let original = metadata.localIdentifier { state.withLock { $0.saved[original] = identifier } }
        return identifier
    }
    func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? {
        try await live.movie(of: localIdentifier, into: directory)
    }
    func ownPicture(localIdentifier: String) async -> UIImage? { await live.ownPicture(localIdentifier: localIdentifier) }
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        let bytes = try await live.readStoredAssetBytes(localIdentifier: localIdentifier)
        state.withLock { $0.bytes[localIdentifier] = bytes }
        return bytes
    }
    func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws {
        try await live.carryLibraryChanges(pairs, withPlace: withPlace)
    }
    func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws {
        state.withLock { $0.offered.formUnion(pairs.map { $0.original }) }
    }
}
