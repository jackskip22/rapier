// SPDX-License-Identifier: AGPL-3.0-only
import {ANDROID_SYNC_IDENTITY} from '../family/products.mjs';
export const SYNC_PACKAGE = ANDROID_SYNC_IDENTITY.id;
export const SYNC_RETURN_PATHS = Object.freeze(['/sync/github', '/sync/dropbox', '/sync/onedrive', '/sync/icloud', '/sync/cloudflare', '/sync/workspace']);
export const SYNC_PLACEHOLDER = 'REPLACE-WITH-RAPIER-SYNC-PLAY-APP-SIGNING-SHA-256';
export const SYNC_SIGNING_SHA256 = Object.freeze([SYNC_PLACEHOLDER]);
const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

export function assetLinks(fingerprints = SYNC_SIGNING_SHA256) {
	if (!fingerprints.length || fingerprints.some(value => value !== SYNC_PLACEHOLDER && !FINGERPRINT.test(value)))
		throw new Error('refused: a Rapier Sync signing fingerprint is not an uppercase colon-separated SHA-256');
	return [{relation: ['delegate_permission/common.handle_all_urls'], target: {namespace: 'android_app', package_name: SYNC_PACKAGE, sha256_cert_fingerprints: [...fingerprints]}}];
}
export const assetLinksFilled = (fingerprints = SYNC_SIGNING_SHA256) => fingerprints.every(value => FINGERPRINT.test(value));
