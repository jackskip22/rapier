// SPDX-License-Identifier: AGPL-3.0-only

export {handSigningLinkToApps, dropSigningLinkFromApps} from './hand-over.mjs';

export {
  SIGNING_PEN_SIZE,
  SIGNING_PEN_OPTIONS,
  signingPenPath,
} from '../draw/pen-path.mjs';

export {
  DEFAULT_SIGNATURE_WIDTH,
  DEFAULT_SIGNATURE_HEIGHT,
  normalizeSignatureStrokes,
  normalizeSignatureBox,
  buildSignatureSVG,
  readSignatureSVG,
  isSignatureDataUrl,
  normalizeSignatureFence,
  normalizeSignatureLayout,
  findMarkdownSignatureBoxes,
  markdownHasEmptySignatureBox,
  addMarkdownSignatureBox,
  updateMarkdownSignatureBox,
  removeMarkdownSignatureBox,
  formatSignatureFence,
} from './box.mjs';
export {drawnMarkdown, numberNotes} from './drawn.mjs';
export {lookLines} from './looks.mjs';
export {isFileLine, codeFence, signatureFence, signatureMark, pictureLine} from './lines.mjs';
export {pictureSources, splitPictures, decodeEntities, pictureName, writtenWords, withoutLook, setPictureReader} from './pictures.mjs';

export {
  detectMarkdownSignatures,
  applyDetectedMarkdownBoxes,
  extractPdfPagePrimitives,
  detectPdfPageSignatureBoxes,
  namePlaces,
  roomToSign,
  roomForText,
  printedMarks,
  detectPdfPageTextFields,
  detectPdfDocumentSignatures,
} from './detect.mjs';

export {asWritten, inlineRuns} from './inline.mjs';
export {pageLanguage, signedBy} from './signed-by.mjs';

export {
  writeSignedPdf,
  svgPathToPdfOperators,
  encodePdfLiteralString,
  formatPdfDate,
  readPdfInfoFields,
  renderMarkdownBasePdf,
  buildSignedMarkdownPdf,
} from './pdf-writer.mjs';

export {
  SIGNATURE_KINDS,
  isSignatureKind,
  classifySignatureFormat,
  defaultFilenameForKind,
  mimeForSignatureFormat,
  sanitizeSignatureFilename,
  signedFilenameFor,
  encodePngRgba,
  decodePngRgba,
  renderSignaturePng,
  parseMarkupTree,
  inspectSignatureDocument,
  stageMarkdown,
  buildSignedDocument,
  setPageWriter,
} from './formats.mjs';

export {
  MAX_SIGNING_LINK_LENGTH,
  SIGNATURE_LINK_TOO_LONG_WORDS,
  SIGNATURE_DAILY_LIMIT_WORDS,
  SIGNATURE_OFFLINE_WORDS,
  SIGNATURE_RETRY_WORDS,
  SIGNATURE_EXPIRED_WORDS,
  SIGNATURE_PRIVACY_WORDS,
  SIGNATURE_APPLE_PRIVACY_WORDS,
  SIGNATURE_MICROSOFT_PRIVACY_WORDS,
  cleanSignerName,
  SIGNATURE_LEGAL,
  SIGNATURE_IPHONE_HOMESCREEN_WORDS,
  SIGNATURE_EXPIRY_SECONDS,
  toBase64Url,
  fromBase64Url,
  sha256Hex,
  deflateRaw,
  inflateRaw,
  compactMarkdownForLink,
  markdownBytesForLink,
  generateLinkCredentials,
  encryptWithLinkKey,
  decryptWithLinkKey,
  encryptSignaturePayload,
  decryptSignaturePayload,
  encryptPathwayTwoDocument,
  decryptPathwayTwoDocument,
  encryptPathwayTwoSignedCopy,
  decryptPathwayTwoSignedCopy,
  makePathwayOneLinks,
  makePathwayTwoLinks,
  makePathwayTwoAppleLinks,
  makePathwayTwoMicrosoftLinks,
  makePathwayTwoDropboxLinks,
  parseSignatureLinkFragment,
} from './links.mjs';

export {
  APPLE_CLOUDKIT_ORIGIN,
  APPLE_PUBLIC_CONFIG,
  APPLE_PRIVATE_ZONE_NAME,
  APPLE_PRIVATE_RECORD_TYPE,
  APPLE_PRIVATE_FOLDER,
  APPLE_PUBLIC_RECORD_TYPE,
  MAX_APPLE_DOCUMENT_BYTES,
  MAX_APPLE_OPEN_LINKS_PER_SENDER,
  MAX_APPLE_TTL_SECONDS,
  ALLOWED_APPLE_TTL_SECONDS,
  MAX_APPLE_LINKS_PER_SENDER_HOUR,
  MIN_APPLE_SENDER_INTERVAL_MS,
  APPLE_CLOUDKIT_FREE_ALLOWANCE,
  ESTIMATED_PUBLIC_RECORD_DB_BYTES,
  APPLE_CLOUDKIT_GUARD_LIMITS,
  APPLE_SIGNING_WORDS,
  publicRecordNameForId,
  privateRecordNameForPath,
  ownerTagForSender,
  createAppleRateLimiter,
  inspectPublicDatabaseUsage,
  pruneExpiredPublicRecords,
  assertWithinAppleCapsAndGuard,
  sendAppleSigningLink,
  readAppleClientDocument,
  submitAppleClientSignature,
  checkAndPickupAppleSignature,
  deleteAppleSigningLink,
  readICloudRedirect,
  beginAppleSigningAuth,
  completeAppleSigningAuth,
} from './apple.mjs';

export {
  MICROSOFT_SIGNING_FOLDER,
  MAX_MICROSOFT_DOCUMENT_BYTES,
  MAX_MICROSOFT_OPEN_LINKS_PER_SENDER,
  MAX_MICROSOFT_TTL_SECONDS,
  MICROSOFT_SIGNING_WORDS,
  sendMicrosoftSigningLink,
  readMicrosoftClientDocument,
  submitMicrosoftClientSignature,
  checkAndPickupMicrosoftSignature,
  deleteMicrosoftSigningLink,
} from './microsoft.mjs';

export {
  DROPBOX_SIGNING_FOLDER,
  MAX_DROPBOX_DOCUMENT_BYTES,
  MAX_DROPBOX_OPEN_LINKS_PER_SENDER,
  MAX_DROPBOX_TTL_SECONDS,
  DROPBOX_SIGNING_WORDS,
  sendDropboxSigningLink,
  readDropboxClientDocument,
  submitDropboxClientSignature,
  checkAndPickupDropboxSignature,
  deleteDropboxSigningLink,
} from './dropbox.mjs';

export {
  CLOUDFLARE_SIGNING_INDEX_PATH,
  CLOUDFLARE_SIGNING_STORAGE_KEY,
  CLOUDFLARE_SIGNING_WORDS,
  recordCloudflareSentLink,
  syncCloudflareSignedCopies,
  markCloudflareSignedCopySeen,
  readCloudflareSignedCopy,
  deleteCloudflareSignedCopy,
} from './cloudflare.mjs';

export {MAX_PENDING_CHECKS, checkPendingSigning} from './pending.mjs';
export {listApplePendingLinks} from './apple.mjs';
export {appleUnfinishedLine} from '../notes/icloud-auth.mjs';
export {listMicrosoftPendingLinks} from './microsoft.mjs';
export {listDropboxPendingLinks} from './dropbox.mjs';
export {listCloudflarePendingLinks} from './cloudflare.mjs';
export {handPendingToHost} from './native-check.mjs';

export {lettersFor} from './pdf-letters.mjs';
