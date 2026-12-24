// SPDX-License-Identifier: AGPL-3.0-only

import {sha256Hex, makePathwayTwoMicrosoftLinks} from './links.mjs';
import {submitAppleClientSignature} from './apple.mjs';
import {createOwnStorageSigning, fail, readBounded, MAX_DOCUMENT_BYTES, MAX_OPEN_LINKS_PER_SENDER, MAX_TTL_SECONDS, ALLOWED_TTL_SECONDS} from './own-storage.mjs';

const encoder = new TextEncoder();

export const MICROSOFT_GRAPH_ORIGIN = 'https://graph.microsoft.com';
export const MICROSOFT_SHARES_ORIGIN = 'https://api.onedrive.com';
export const MICROSOFT_SIGNING_FOLDER = 'Rapier Signatures';
export const MAX_MICROSOFT_DOCUMENT_BYTES = MAX_DOCUMENT_BYTES;
export const MAX_MICROSOFT_OPEN_LINKS_PER_SENDER = MAX_OPEN_LINKS_PER_SENDER;
export const MAX_MICROSOFT_TTL_SECONDS = MAX_TTL_SECONDS;
export const ALLOWED_MICROSOFT_TTL_SECONDS = ALLOWED_TTL_SECONDS;

export const MICROSOFT_SIGNING_WORDS = Object.freeze({
	tooLarge: 'File is larger than 4 MB. Use a smaller file.',
	senderOpenLimit: 'You already have 20 open signing links. Delete an old link or wait for one to be signed.',
	rateLimited: 'Too many signing links right now. Wait a moment and try again.',
	quota: 'Your OneDrive is full. Free some space and try again.',
	authRequired: 'Sign in with Microsoft to continue.',
	expired: 'Signing link expired.',
	tampered: 'Document data failed its integrity check.',
	wrongKey: 'Could not unlock document with this link key.',
	savedToOneDrive: 'Saved to your OneDrive.',
	shareNeeded: 'To make a link the signer can open, Microsoft needs your OK to share this one file.',
	shareRefused: 'Microsoft did not allow a link for this file. Nothing was sent. You can try again.',
});

const GRAPH_DRIVE = MICROSOFT_GRAPH_ORIGIN + '/v1.0/me/drive';
const SHARE_RE = /^u![A-Za-z0-9_-]{8,2048}$/;
const pathOf = (id, name) => `${GRAPH_DRIVE}/special/approot:/${encodeURIComponent(MICROSOFT_SIGNING_FOLDER)}/${id === null ? '' : encodeURIComponent(id) + '/'}${encodeURIComponent(name)}`;
async function graph({target, url, init = {}, fetchFn, wait, retries = 2, token = target.accessToken}) {
	for (let attempt = 0; ; attempt++) {
		const response = await fetchFn(url, {...init, headers: {Authorization: 'Bearer ' + token, ...(init.headers || {})}});
		if (response.status === 401) throw fail('auth', MICROSOFT_SIGNING_WORDS.authRequired, {status: 401});
		if (response.status === 507) throw fail('quota', MICROSOFT_SIGNING_WORDS.quota, {status: 507});
		if ((response.status === 429 || response.status === 503) && attempt < retries) {
			const seconds = Math.min(30, Math.max(1, Number(response.headers?.get?.('retry-after')) || 2));
			await wait(seconds * 1000);
			continue;
		}
		return response;
	}
}

async function putFile({target, id, name, bytes, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name) + ':/content?@microsoft.graph.conflictBehavior=replace', init: {method: 'PUT', headers: {'Content-Type': 'application/octet-stream'}, body: bytes}, fetchFn, wait});
	if (res.status !== 200 && res.status !== 201) throw fail('provider', 'Could not save to your OneDrive.', {status: res.status});
	const body = await res.json().catch(() => ({}));
	return {itemId: String(body.id || ''), size: Number(body.size ?? bytes.byteLength)};
}

async function getFile({target, id, name, maxBytes, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name) + ':/content', fetchFn, wait});
	if (res.status === 404) return null;
	if (!res.ok) throw fail('provider', 'Could not read your OneDrive.', {status: res.status});
	return readBounded(res, maxBytes, MICROSOFT_SIGNING_WORDS.tooLarge);
}

async function deleteFile({target, id, name, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name), init: {method: 'DELETE'}, fetchFn, wait});
	return res.status === 204 || res.status === 200 || res.status === 404;
}

async function anonymousViewLink({shareToken, itemId, fetchFn, wait}) {
	let res;
	try {
		res = await graph({target: null, token: shareToken, url: `${GRAPH_DRIVE}/items/${encodeURIComponent(itemId)}/createLink`, init: {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({type: 'view', scope: 'anonymous'})}, fetchFn, wait});
	} catch (err) {
		if (err?.code === 'auth') throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: 401});
		throw err;
	}
	const body = await res.json().catch(() => ({}));
	const webUrl = body?.link?.webUrl;
	if (res.status === 403 || res.status === 400 || res.status === 404 || !res.ok) throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: res.status});
	if (typeof webUrl !== 'string' || !webUrl.startsWith('https://')) throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: res.status});
	return 'u!' + btoa(webUrl).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function ownerTagForMicrosoftSender({target, fetchFn, wait}) {
	const res = await graph({target, url: GRAPH_DRIVE + '?$select=id', fetchFn, wait});
	if (!res.ok) throw fail('provider', 'Could not read your OneDrive.', {status: res.status});
	const body = await res.json().catch(() => ({}));
	return (await sha256Hex(encoder.encode('onedrive:' + String(body.id || '')))).slice(0, 32);
}

const signing = createOwnStorageSigning({
	provider: 'onedrive',
	label: 'OneDrive',
	words: MICROSOFT_SIGNING_WORDS,
	signedFlag: 'alreadyInOneDrive',
	put: putFile,
	get: getFile,
	remove: deleteFile,
	ownerTag: ownerTagForMicrosoftSender,
	share: anonymousViewLink,
	makeLinks: makePathwayTwoMicrosoftLinks,
	shareUrl: share => SHARE_RE.test(share) ? `${MICROSOFT_SHARES_ORIGIN}/v1.0/shares/${share}/root/content` : null,
});

export const sendMicrosoftSigningLink = options => signing.send(options);
export const readMicrosoftClientDocument = options => signing.read(options);
export const checkAndPickupMicrosoftSignature = options => signing.checkAndPickup(options);
export const listMicrosoftPendingLinks = options => signing.list(options);
export const deleteMicrosoftSigningLink = options => signing.remove(options);
export const submitMicrosoftClientSignature = submitAppleClientSignature;
