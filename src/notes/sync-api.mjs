// SPDX-License-Identifier: AGPL-3.0-only
import {readSyncState, readSyncStateFrozen} from './sync-state.mjs';
import {PLAIN_DETAIL} from './sync-plain.mjs';
import {createPlainKeySession, KEY_PLAIN_PROVIDERS, KEY_PLAIN_LABELS, plainCorsRule} from './sync-plain-keys.mjs';
import {createPlainFolderSession} from './sync-plain-folder.mjs';
import {createFolderPlainStore} from './plain-folder.mjs';
import {createPlainCompanionSession} from './sync-plain-companion.mjs';
import {createPlainRelay} from './plain-relay.mjs';
import {createProviderSession, providerGate, PROVIDERS, OTHER_PROVIDERS, isOtherProvider, providerUsesSignIn,
	openDrivePicker, pickerRegistered, DRIVE_PICKER, createDeviceStorage, createRememberedDevice, sealingKey, deviceLabel, conflictWhenWords, formatConflictSource, pendingSyncWords, uploadProgressWords, windowsProviderGate} from './sync-provider-session.mjs';
import {plainConflicts, writePlainNote} from './sync-plain-conflicts.mjs';
import {OTHER_SYNC, LINUX_SYNC, WEB_SYNC_PRO, SYNC_UNAVAILABLE, syncAvailability} from './sync-config.mjs';
import {createWindowsPlainFetch, createWindowsFolderPicker} from './sync-windows.mjs';
import {ensureCloudflareSyncWorker, listCloudflareAccounts} from './cloudflare-setup.mjs';
import {coarseDeviceLabel, HISTORY_CAPS, HISTORY_PROVIDERS} from './sync-history.mjs';
import {beginShareConsent, isShareReturn, shareReturnProvider, finishShareConsent, shareConsentAnswer, SHARE_CHANNEL} from './onedrive-share-consent.mjs';
import {qrMatrix, qrSvg, encodeJoinPayload, decodeJoinPayload} from './qr-code.mjs';
import {detectBrowserBlock} from './provider-http.mjs';
export {readSyncState, readSyncStateFrozen, PLAIN_DETAIL, createPlainKeySession, KEY_PLAIN_PROVIDERS, KEY_PLAIN_LABELS, plainCorsRule,
	createPlainFolderSession, createFolderPlainStore,
	createPlainCompanionSession, createPlainRelay, createProviderSession, providerGate, PROVIDERS, OTHER_PROVIDERS, isOtherProvider,
	providerUsesSignIn, openDrivePicker, pickerRegistered, DRIVE_PICKER, createDeviceStorage, createRememberedDevice, sealingKey, deviceLabel, conflictWhenWords, formatConflictSource, pendingSyncWords, uploadProgressWords, windowsProviderGate, OTHER_SYNC, LINUX_SYNC, WEB_SYNC_PRO, SYNC_UNAVAILABLE, syncAvailability, createWindowsPlainFetch, createWindowsFolderPicker,
	plainConflicts, writePlainNote, ensureCloudflareSyncWorker, listCloudflareAccounts, coarseDeviceLabel, HISTORY_CAPS, HISTORY_PROVIDERS, qrMatrix, qrSvg, encodeJoinPayload, decodeJoinPayload,
	beginShareConsent, isShareReturn, shareReturnProvider, finishShareConsent, shareConsentAnswer, SHARE_CHANNEL, detectBrowserBlock};
