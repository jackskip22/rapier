// SPDX-License-Identifier: MIT
// Safe Photos library Archiver: converts library assets to JPEG XL (and, when
// `JXLProRAWDNGSwitch.isEnabled` is turned on, ProRAW DNGs to lossless DNG 1.7 with JPEG XL inside),
// preserves original filename, creationDate, GPS location, favorite flag, user albums, and embedded metadata,
// verifies the saved PhotoKit resource bytes (byte-for-byte JPEG restoration for JPEGs; bit-for-bit raw pixels
// and tags for ProRAW DNGs), and ONLY THEN asks PhotoKit to move verified originals into Recently Deleted.
import Foundation
import ImageIO
import Photos
import UniformTypeIdentifiers

public struct JXLArchiveCandidateRecord: Sendable {
    public let localIdentifier: String
    public let originalData: Data
    public let originalSha256: String
    public let metadata: JXLAssetMetadata
    public let custody: JXLArchiveAssetCustody

    public init(
        localIdentifier: String,
        originalData: Data,
        originalSha256: String? = nil,
        metadata: JXLAssetMetadata,
        custody: JXLArchiveAssetCustody? = nil
    ) {
        let resolvedSha256 = (originalSha256 ?? JXLDigest.sha256Hex(originalData)).lowercased()
        self.localIdentifier = localIdentifier
        self.originalData = originalData
        self.originalSha256 = resolvedSha256
        self.metadata = metadata
        if let custody {
            self.custody = custody
        } else {
            let defaultIdentity = JXLArchiveResourceIdentity(
                assetLocalIdentifier: localIdentifier,
                kind: .photo,
                uniformTypeIdentifier: metadata.uniformTypeIdentifier,
                originalFilename: metadata.originalFilename,
                byteCount: originalData.count,
                sha256: resolvedSha256
            )
            self.custody = JXLArchiveAssetCustody(
                mediaTypeIsImage: true,
                resources: [.photo],
                isLivePhoto: false,
                hasAdjustments: false,
                adjustmentFormatIdentifier: nil,
                modificationDate: metadata.creationDate,
                checkedResource: defaultIdentity
            )
        }
    }
}

public protocol JXLPhotoLibraryBackend: Sendable {
    func loadCandidate(localIdentifier: String) async throws -> JXLArchiveCandidateRecord
    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody
    func saveNewJPEGXLAsset(fileURL: URL, preferredFilename: String, metadata: JXLAssetMetadata) async throws -> String
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data
    func moveOriginalsToRecentlyDeleted(localIdentifiers: [String]) async throws
}

public extension JXLPhotoLibraryBackend {
    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        let record = try await loadCandidate(localIdentifier: localIdentifier)
        return record.custody
    }
}

public struct LivePhotoLibraryBackend: JXLPhotoLibraryBackend {
    public init() {}

    public func loadCandidate(localIdentifier: String) async throws -> JXLArchiveCandidateRecord {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_INPUT", message: "Photo asset '\(localIdentifier)' was not found in library.")
        }
        let scratch = FileManager.default.temporaryDirectory
            .appendingPathComponent("archive-in-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }

        let exported = try await JXLPhotosService.exportAssetForArchive(asset: asset, into: scratch)
        let bytes = try Data(contentsOf: exported.picked.stagedFileURL)
        return JXLArchiveCandidateRecord(
            localIdentifier: localIdentifier,
            originalData: bytes,
            originalSha256: exported.picked.sha256,
            metadata: exported.picked.metadata,
            custody: exported.custody
        )
    }

    public func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_INPUT", message: "Photo asset '\(localIdentifier)' was not found before move.")
        }
        let scratch = FileManager.default.temporaryDirectory
            .appendingPathComponent("archive-check-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }

        return try await JXLPhotosService.inspectCurrentAssetCustody(asset: asset, into: scratch)
    }

    public func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata
    ) async throws -> String {
        try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: fileURL,
            preferredFilename: preferredFilename,
            metadata: metadata
        )
    }

    public func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_IO", message: "Newly created JPEG XL asset '\(localIdentifier)' could not be fetched for read-back check.")
        }
        let scratch = FileManager.default.temporaryDirectory
            .appendingPathComponent("archive-verify-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }

        let exported = try await JXLPhotosService.exportOriginalAssetResource(asset: asset, into: scratch)
        return try Data(contentsOf: exported.stagedFileURL)
    }

    public func moveOriginalsToRecentlyDeleted(localIdentifiers: [String]) async throws {
        guard !localIdentifiers.isEmpty else { return }
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: localIdentifiers, options: nil)
        guard assets.count == localIdentifiers.count else {
            throw JXLError(code: "JXL_IO", message: "Expected \(localIdentifiers.count) original assets for Recently Deleted, found \(assets.count).")
        }
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.deleteAssets(assets)
        }
    }
}

public enum JXLArchiveItemStatus: Equatable, Sendable {
    case archivedAndMovedToRecentlyDeleted(newAssetIdentifier: String, savedBytes: Int)
    case archivedOriginalKept(newAssetIdentifier: String, reason: String)
    case archivedOriginalKeptDeleteDeclined(newAssetIdentifier: String, errorMessage: String)
    case skippedAlreadyJPEGXL
    case skippedNotSmaller(originalBytes: Int, candidateBytes: Int)
    /// Not a JPEG: on this build only a JPEG, which comes back byte for byte, may replace its original (unless the ProRAW DNG
    /// switch is explicitly turned on for exact DNG 1.7 archiving). HEIC, PNG and other originals stay where they are.
    case skippedOriginalKeptNotJPEG
    case failedOriginalKept(code: String, message: String)
}

public struct JXLArchiveItemReport: Equatable, Sendable {
    public let originalIdentifier: String
    public let filename: String
    public let originalBytes: Int
    public let jxlBytes: Int
    public let status: JXLArchiveItemStatus
}

public struct JXLArchiveBatchReport: Equatable, Sendable {
    public let items: [JXLArchiveItemReport]
    public let totalBytesSaved: Int
    public let movedToRecentlyDeletedCount: Int
    public let keptOriginalsCount: Int
}

public actor JXLArchiver {
    private struct ProvisionalEntry {
        let id: String
        let name: String
        let origBytes: Int
        let jxlBytes: Int
        let newId: String?
        let exportedCustody: JXLArchiveAssetCustody?
        let failure: JXLArchiveItemStatus?
    }

    private let engine: JXLEngineProtocol
    private let photoBackend: JXLPhotoLibraryBackend
    private let requireNativeImageIODecode: Bool
    private let replacesNonJPEGOriginals: Bool

    #if DEBUG
    /// Test-only (Barry, 29 Nov): exercises the post-save byte verifier on a non-JPEG. Release builds cannot reach it,
    /// so no caller can bypass the rule that only a JPEG may replace its original.
    init(
        engine: JXLEngineProtocol,
        photoBackend: JXLPhotoLibraryBackend,
        requireNativeImageIODecode: Bool,
        replacingNonJPEGOriginalsForTesting: Bool
    ) {
        self.engine = engine
        self.photoBackend = photoBackend
        self.requireNativeImageIODecode = requireNativeImageIODecode
        self.replacesNonJPEGOriginals = replacingNonJPEGOriginalsForTesting
    }
    #endif

    public init(
        engine: JXLEngineProtocol = JXLEngine.shared,
        photoBackend: JXLPhotoLibraryBackend = LivePhotoLibraryBackend(),
        requireNativeImageIODecode: Bool = true
    ) {
        self.engine = engine
        self.photoBackend = photoBackend
        self.requireNativeImageIODecode = requireNativeImageIODecode
        self.replacesNonJPEGOriginals = false
    }

    /// Archives `localIdentifiers` safely:
    /// 1. Converts each photo (JPEGs use exact lossless recompression; ProRAW DNGs when `JXLProRAWDNGSwitch.isEnabled`
    ///    use exact lossless DNG 1.7 JPEG XL so raw pixels and tags rebuild bit-for-bit).
    /// 2. Checks the encoded output BEFORE saving (including byte-for-byte `restoreJPEG` or bit-for-bit DNG raw decode).
    /// 3. Saves the new asset with original filename, date, place, favorite, and user albums.
    /// 4. Reads back the stored PhotoKit resource and checks SHA-256 + exact reconstruction again.
    /// 5. Moves an original to Recently Deleted ONLY when its asset is a qualified single-resource untouched photo
    ///    whose resource identity, size, and modification remain unchanged at the moment of the move.
    public func archiveAssets(
        localIdentifiers: [String],
        jpegEffort: Int = 7,
        nonJPEGFidelity: JXLFidelity = .lossy(quality: 90),
        nonJPEGEffort: Int = 7,
        allowLargerFiles: Bool = false,
        onItemProgress: (@Sendable (Int, Int, Double) -> Void)? = nil
    ) async throws -> JXLArchiveBatchReport {
        var provisional: [ProvisionalEntry] = []
        let total = localIdentifiers.count
        let proRAWSwitchEnabled = JXLProRAWDNGSwitch.isEnabled

        for (index, assetId) in localIdentifiers.enumerated() {
            try Task.checkCancellation()
            var resolvedFilename = assetId
            do {
                let candidate = try await photoBackend.loadCandidate(localIdentifier: assetId)
                let origData = candidate.originalData
                let origDigest = candidate.originalSha256
                let filename = candidate.metadata.originalFilename
                resolvedFilename = filename

                if JXLSignature.isValidJPEGXL(origData)
                    || candidate.metadata.uniformTypeIdentifier == JXLUTType.jpegXL.identifier
                    || (proRAWSwitchEnabled && JXLDNGConverter.isJXLEncodedDNG(origData)) {
                    provisional.append(ProvisionalEntry(
                        id: assetId,
                        name: filename,
                        origBytes: origData.count,
                        jxlBytes: origData.count,
                        newId: nil,
                        exportedCustody: nil,
                        failure: .skippedAlreadyJPEGXL
                    ))
                    continue
                }

                let isJPEG = JXLSignature.isJPEG(origData) && !JXLImageAdmission.requiresColorManagedJPEGDecode(data: origData)
                let isProRAWDNG = !isJPEG && proRAWSwitchEnabled && JXLDNGConverter.canConvertAsProRAWDNG(data: origData)

                if !isJPEG && !isProRAWDNG && !replacesNonJPEGOriginals {
                    provisional.append(ProvisionalEntry(
                        id: assetId,
                        name: filename,
                        origBytes: origData.count,
                        jxlBytes: origData.count,
                        newId: nil,
                        exportedCustody: nil,
                        failure: .skippedOriginalKeptNotJPEG
                    ))
                    onItemProgress?(index, total, 1.0)
                    continue
                }
                let encoded: JXLEncodeOutput
                if isJPEG {
                    encoded = try await engine.recompressJPEG(
                        origData,
                        effort: min(9, max(1, jpegEffort)),
                        gainMap: true
                    ) { frac in
                        onItemProgress?(index, total, frac * 0.7)
                    }
                } else if isProRAWDNG {
                    let dngOpts = JXLEncodeOptions(
                        fidelity: .exact,
                        effort: min(9, max(1, nonJPEGEffort)),
                        preserveMetadata: true,
                        preserveProRAWDNG: true
                    )
                    encoded = try await engine.encodeProRAWDNG(origData, options: dngOpts) { frac in
                        onItemProgress?(index, total, frac * 0.7)
                    }
                } else {
                    let opts = JXLEncodeOptions(
                        fidelity: nonJPEGFidelity,
                        effort: nonJPEGEffort,
                        preserveMetadata: true,
                        preserveProRAWDNG: false
                    )
                    encoded = try await engine.encode(origData, fileName: filename, options: opts) { frac in
                        onItemProgress?(index, total, frac * 0.7)
                    }
                }

                if !allowLargerFiles && encoded.bytes.count >= origData.count {
                    provisional.append(ProvisionalEntry(
                        id: assetId,
                        name: filename,
                        origBytes: origData.count,
                        jxlBytes: encoded.bytes.count,
                        newId: nil,
                        exportedCustody: nil,
                        failure: .skippedNotSmaller(originalBytes: origData.count, candidateBytes: encoded.bytes.count)
                    ))
                    continue
                }

                // Step A: Pre-save verification (rapier-jxl worker + byte-for-byte JPEG or bit-for-bit DNG raw check + iOS ImageIO decode check).
                try await verifyJXLBeforeAndAfterStorage(
                    originalData: origData,
                    originalSha256: origDigest,
                    isJPEG: isJPEG,
                    isProRAWDNG: isProRAWDNG,
                    jxlBytes: encoded.bytes
                )
                onItemProgress?(index, total, 0.85)

                // Step B: Write the verified output once to disk and save to Photos directly from that file URL.
                let archivedFilename = JXLFilesService.outputFilename(for: filename, isProRAWDNG: isProRAWDNG)
                let verifiedByteCount = encoded.bytes.count
                let verifiedSha256 = encoded.sha256
                let scratchDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("app.jpegxl.archiver-\(UUID().uuidString.lowercased())", isDirectory: true)
                try FileManager.default.createDirectory(at: scratchDir, withIntermediateDirectories: true)
                defer { try? FileManager.default.removeItem(at: scratchDir) }
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(verifiedByteCount), at: scratchDir)
                let verifiedFileURL = scratchDir.appendingPathComponent(
                    JXLSharedContainer.sanitizeFilename(archivedFilename),
                    isDirectory: false
                )
                do {
                    try encoded.bytes.write(to: verifiedFileURL, options: .atomic)
                } catch {
                    throw JXLDiskSpace.normalizeWriteError(error)
                }
                let newAssetId = try await photoBackend.saveNewJPEGXLAsset(
                    fileURL: verifiedFileURL,
                    preferredFilename: archivedFilename,
                    metadata: candidate.metadata
                )

                // Step C: Read back the actual bytes stored inside PhotoKit and verify custody before allowing deletion!
                let storedBytes = try await photoBackend.readStoredAssetBytes(localIdentifier: newAssetId)
                guard storedBytes.count == verifiedByteCount, JXLDigest.sha256Hex(storedBytes) == verifiedSha256 else {
                    throw JXLError(
                        code: "JXL_VERIFICATION",
                        message: "Photos saved a different file from the one checked, so the original stays."
                    )
                }
                if isJPEG {
                    let restoredFromPhotoKit = try await engine.restoreJPEG(storedBytes)
                    guard restoredFromPhotoKit == origData, JXLDigest.sha256Hex(restoredFromPhotoKit) == origDigest else {
                        throw JXLError(
                            code: "JXL_RECONSTRUCTION",
                            message: "The saved JPEG XL didn't give back the original JPEG, so the original stays."
                        )
                    }
                } else if isProRAWDNG {
                    let verifiedStoredDNG = try await engine.verifyArchiveCandidate(originalData: origData, encodedJXL: storedBytes)
                    guard verifiedStoredDNG else {
                        throw JXLError(
                            code: "JXL_RECONSTRUCTION",
                            message: "The saved file didn't give back the ProRAW photo exactly, so the original stays."
                        )
                    }
                }

                provisional.append(ProvisionalEntry(
                    id: assetId,
                    name: filename,
                    origBytes: origData.count,
                    jxlBytes: encoded.bytes.count,
                    newId: newAssetId,
                    exportedCustody: candidate.custody,
                    failure: nil
                ))
                onItemProgress?(index, total, 1.0)
            } catch is CancellationError {
                throw CancellationError()
            } catch let jxlErr as JXLError {
                provisional.append(ProvisionalEntry(
                    id: assetId,
                    name: resolvedFilename,
                    origBytes: 0,
                    jxlBytes: 0,
                    newId: nil,
                    exportedCustody: nil,
                    failure: .failedOriginalKept(code: jxlErr.code, message: jxlErr.message)
                ))
            } catch {
                provisional.append(ProvisionalEntry(
                    id: assetId,
                    name: resolvedFilename,
                    origBytes: 0,
                    jxlBytes: 0,
                    newId: nil,
                    exportedCustody: nil,
                    failure: .failedOriginalKept(code: "JXL_IO", message: error.localizedDescription)
                ))
            }
        }

        // Step D: Gate original deletion on single-resource untouched qualification and unchanged identity/size/modification at move.
        var movableOriginalIDs: [String] = []
        var keepReasonByID: [String: String] = [:]
        for entry in provisional where entry.failure == nil && entry.newId != nil {
            try Task.checkCancellation()
            guard let exportedCustody = entry.exportedCustody else {
                keepReasonByID[entry.id] = "missing-custody"
                continue
            }
            if let reason = exportedCustody.qualificationFailureReason {
                keepReasonByID[entry.id] = reason
                continue
            }
            do {
                let liveCustody = try await photoBackend.currentCustody(localIdentifier: entry.id)
                if exportedCustody.isUnchangedForDeletion(atMove: liveCustody) {
                    movableOriginalIDs.append(entry.id)
                } else {
                    keepReasonByID[entry.id] = liveCustody.qualificationFailureReason ?? "resource-changed-before-move"
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                keepReasonByID[entry.id] = "resource-changed-before-move"
            }
        }

        var deleteErrorMessage: String?
        if !movableOriginalIDs.isEmpty {
            do {
                try await photoBackend.moveOriginalsToRecentlyDeleted(localIdentifiers: movableOriginalIDs)
            } catch {
                deleteErrorMessage = error.localizedDescription
            }
        }

        var itemReports: [JXLArchiveItemReport] = []
        var totalSaved = 0
        var movedCount = 0
        var keptCount = 0

        for entry in provisional {
            if let earlyStatus = entry.failure {
                keptCount += 1
                itemReports.append(JXLArchiveItemReport(
                    originalIdentifier: entry.id,
                    filename: entry.name,
                    originalBytes: entry.origBytes,
                    jxlBytes: entry.jxlBytes,
                    status: earlyStatus
                ))
            } else if let newId = entry.newId {
                if let keepReason = keepReasonByID[entry.id] {
                    keptCount += 1
                    itemReports.append(JXLArchiveItemReport(
                        originalIdentifier: entry.id,
                        filename: entry.name,
                        originalBytes: entry.origBytes,
                        jxlBytes: entry.jxlBytes,
                        status: .archivedOriginalKept(newAssetIdentifier: newId, reason: keepReason)
                    ))
                } else if let deleteErrorMessage {
                    keptCount += 1
                    itemReports.append(JXLArchiveItemReport(
                        originalIdentifier: entry.id,
                        filename: entry.name,
                        originalBytes: entry.origBytes,
                        jxlBytes: entry.jxlBytes,
                        status: .archivedOriginalKeptDeleteDeclined(newAssetIdentifier: newId, errorMessage: deleteErrorMessage)
                    ))
                } else {
                    let saved = max(0, entry.origBytes - entry.jxlBytes)
                    totalSaved += saved
                    movedCount += 1
                    itemReports.append(JXLArchiveItemReport(
                        originalIdentifier: entry.id,
                        filename: entry.name,
                        originalBytes: entry.origBytes,
                        jxlBytes: entry.jxlBytes,
                        status: .archivedAndMovedToRecentlyDeleted(newAssetIdentifier: newId, savedBytes: saved)
                    ))
                }
            }
        }

        return JXLArchiveBatchReport(
            items: itemReports,
            totalBytesSaved: totalSaved,
            movedToRecentlyDeletedCount: movedCount,
            keptOriginalsCount: keptCount
        )
    }

    private func verifyJXLBeforeAndAfterStorage(
        originalData: Data,
        originalSha256: String,
        isJPEG: Bool,
        isProRAWDNG: Bool,
        jxlBytes: Data
    ) async throws {
        if isProRAWDNG {
            guard JXLDNGConverter.isJXLEncodedDNG(jxlBytes) else {
                throw JXLError(code: "JXL_DECODE", message: "Encoded ProRAW archive output lacks a valid DNG 1.7 JPEG XL container.")
            }
            let dngVerified = try await engine.verifyArchiveCandidate(originalData: originalData, encodedJXL: jxlBytes)
            guard dngVerified else {
                throw JXLError(code: "JXL_VERIFICATION", message: "DNG 1.7 archive verification failed.")
            }
        } else {
            guard JXLSignature.isValidJPEGXL(jxlBytes) else {
                throw JXLError(code: "JXL_DECODE", message: "Encoded archive output lacks a valid JPEG XL signature.")
            }

            let workerVerified = try await engine.verifyArchiveCandidate(originalData: originalData, encodedJXL: jxlBytes)
            guard workerVerified else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Worker archive verification failed.")
            }

            if isJPEG {
                let rebuilt = try await engine.restoreJPEG(jxlBytes)
                guard rebuilt.count == originalData.count,
                      rebuilt == originalData,
                      JXLDigest.sha256Hex(rebuilt) == originalSha256 else {
                    throw JXLError(
                        code: "JXL_RECONSTRUCTION",
                        message: "The JPEG didn't come back exactly as it was."
                    )
                }
            } else {
                let decoded = try await engine.decode(jxlBytes)
                guard decoded.width > 0, decoded.height > 0, !decoded.rgbaBytes.isEmpty else {
                    throw JXLError(code: "JXL_DECODE", message: "Decoded JPEG XL verification produced empty raster.")
                }
            }
        }

        if requireNativeImageIODecode {
            let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let src = CGImageSourceCreateWithData(jxlBytes as CFData, opts as CFDictionary),
                  CGImageSourceGetCount(src) >= 1,
                  CGImageSourceCreateImageAtIndex(src, 0, opts as CFDictionary) != nil else {
                throw JXLError(code: "JXL_DECODE", message: "iOS ImageIO could not decode the generated output file.")
            }
        }
    }
}
