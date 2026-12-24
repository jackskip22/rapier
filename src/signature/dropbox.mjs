// SPDX-License-Identifier: AGPL-3.0-only
import {sha256Hex, makePathwayTwoDropboxLinks} from './links.mjs';
import {submitAppleClientSignature} from './apple.mjs';
import {createOwnStorageSigning, fail, readBounded, MAX_DOCUMENT_BYTES, MAX_OPEN_LINKS_PER_SENDER, MAX_TTL_SECONDS, ALLOWED_TTL_SECONDS} from './own-storage.mjs';

const encoder = new TextEncoder();
export const DROPBOX_API_ORIGIN = 'https://api.dropboxapi.com';
export const DROPBOX_CONTENT_ORIGIN = 'https://content.dropboxapi.com';
export const DROPBOX_PUBLIC_ORIGIN = 'https://dl.dropboxusercontent.com';
export const DROPBOX_SIGNING_FOLDER = 'Rapier Signatures';
export const MAX_DROPBOX_DOCUMENT_BYTES = MAX_DOCUMENT_BYTES;
export const MAX_DROPBOX_OPEN_LINKS_PER_SENDER = MAX_OPEN_LINKS_PER_SENDER;
export const MAX_DROPBOX_TTL_SECONDS = MAX_TTL_SECONDS;
export const ALLOWED_DROPBOX_TTL_SECONDS = ALLOWED_TTL_SECONDS;

export const DROPBOX_SIGNING_WORDS = Object.freeze({
	tooLarge: 'File is larger than 4 MB. Use a smaller file.',
	senderOpenLimit: 'You already have 20 open signing links. Delete an old link or wait for one to be signed.',
	rateLimited: 'Too many signing links right now. Wait a moment and try again.',
	quota: 'Your Dropbox is full. Free some space and try again.',
	authRequired: 'Sign in with Dropbox to continue.',
	expired: 'Signing link expired.',
	tampered: 'Document data failed its integrity check.',
	wrongKey: 'Could not unlock document with this link key.',
	savedToDropbox: 'Saved to your Dropbox.',
	shareNeeded: 'To make a link the signer can open, Dropbox needs your OK to share this one file.',
	shareRefused: 'Dropbox did not allow a link for this file. Nothing was sent. You can try again.',
});

const SHARE_PATH = /^\/scl\/fi\/[A-Za-z0-9_-]{4,128}\/[^/?#]{1,160}\?rlkey=[A-Za-z0-9_-]{4,128}(&st=[A-Za-z0-9_-]{1,128})?$/;
const toShare = path => btoa(path).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function dropboxShareUrl(share) {
	if (typeof share !== 'string' || !/^[A-Za-z0-9_-]{8,2048}$/.test(share)) return null;
	try {
		const path = atob(share.replace(/-/g, '+').replace(/_/g, '/'));
		return SHARE_PATH.test(path) ? DROPBOX_PUBLIC_ORIGIN + path : null;
	} catch (_) { return null; }
}

const asciiJson = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const pathOf = (id, name) => '/' + DROPBOX_SIGNING_FOLDER + '/' + (id === null ? '' : id + '/') + name;

async function call({token, url, args, body, fetchFn, wait, retries = 2}) {
	const content = url.startsWith(DROPBOX_CONTENT_ORIGIN);
	const headers = {Authorization: 'Bearer ' + token, ...(content ? {'Dropbox-API-Arg': asciiJson(args), ...(body !== undefined ? {'Content-Type': 'application/octet-stream'} : {})} : {'Content-Type': 'application/json'})};
	for (let attempt = 0; ; attempt++) {
		const response = await fetchFn(url, {method: 'POST', headers, body: content ? body : JSON.stringify(args)});
		if (response.status === 401) throw fail('auth', DROPBOX_SIGNING_WORDS.authRequired, {status: 401});
		if ((response.status === 429 || response.status === 503) && attempt < retries) {
			await wait(Math.min(30, Math.max(1, Number(response.headers?.get?.('retry-after')) || 2)) * 1000);
			continue;
		}
		return response;
	}
}
const errorOf = async response => String((await response.json().catch(() => ({})))?.error_summary || '');
const api = (path) => DROPBOX_API_ORIGIN + '/2/' + path;
const content = (path) => DROPBOX_CONTENT_ORIGIN + '/2/' + path;

async function put({target, id, name, bytes, fetchFn, wait}) {
	const res = await call({token: target.accessToken, url: content('files/upload'), args: {path: pathOf(id, name), mode: 'overwrite', autorename: false, mute: true}, body: bytes, fetchFn, wait});
	if (res.status === 409 && (await errorOf(res)).includes('insufficient_space')) throw fail('quota', DROPBOX_SIGNING_WORDS.quota, {status: 409});
	if (!res.ok) throw fail('provider', 'Could not save to your Dropbox.', {status: res.status});
	const row = await res.json().catch(() => ({}));
	return {itemId: String(row.id || ''), size: Number(row.size ?? bytes.byteLength)};
}

async function get({target, id, name, maxBytes, fetchFn, wait}) {
	const res = await call({token: target.accessToken, url: content('files/download'), args: {path: pathOf(id, name)}, fetchFn, wait});
	if (res.status === 409 && (await errorOf(res)).startsWith('path/not_found')) return null;
	if (!res.ok) throw fail('provider', 'Could not read your Dropbox.', {status: res.status});
	return readBounded(res, maxBytes, DROPBOX_SIGNING_WORDS.tooLarge);
}

async function remove({target, id, name, fetchFn, wait}) {
	const res = await call({token: target.accessToken, url: api('files/delete_v2'), args: {path: pathOf(id, name)}, fetchFn, wait});
	return res.ok || res.status === 409 && (await errorOf(res)).startsWith('path_lookup/not_found');
}

async function ownerTag({target, fetchFn, wait}) {
	const folder = '/' + DROPBOX_SIGNING_FOLDER;
	const metadata = () => call({token: target.accessToken, url: api('files/get_metadata'), args: {path: folder}, fetchFn, wait});
	let res = await metadata();
	if (res.status === 409) {
		const made = await call({token: target.accessToken, url: api('files/create_folder_v2'), args: {path: folder, autorename: false}, fetchFn, wait});
		if (!made.ok && made.status !== 409) throw fail('provider', 'Could not save to your Dropbox.', {status: made.status});
		res = await metadata();
	}
	if (!res.ok) throw fail('provider', 'Could not read your Dropbox.', {status: res.status});
	return (await sha256Hex(encoder.encode('dropbox:' + String((await res.json().catch(() => ({}))).id || '')))).slice(0, 32);
}

async function share({shareToken, id, name, fetchFn, wait}) {
	const refused = status => fail('share_refused', DROPBOX_SIGNING_WORDS.shareRefused, {status});
	let res;
	try {
		res = await call({token: shareToken, url: api('sharing/create_shared_link_with_settings'), args: {path: pathOf(id, name)}, fetchFn, wait});
	} catch (err) {
		if (err?.code === 'auth') throw refused(401);
		throw err;
	}
	if (!res.ok) throw refused(res.status);
	const link = (await res.json().catch(() => ({})))?.url;
	let parsed;
	try { parsed = new URL(link); } catch (_) { throw refused(res.status); }
	parsed.searchParams.delete('dl');
	const path = parsed.pathname + parsed.search;
	if (parsed.origin !== 'https://www.dropbox.com' || !SHARE_PATH.test(path)) throw refused(res.status);
	return toShare(path);
}

const signing = createOwnStorageSigning({
	provider: 'dropbox',
	label: 'Dropbox',
	words: DROPBOX_SIGNING_WORDS,
	signedFlag: 'alreadyInDropbox',
	put, get, remove, ownerTag, share,
	makeLinks: makePathwayTwoDropboxLinks,
	shareUrl: dropboxShareUrl,
});

export const sendDropboxSigningLink = options => signing.send(options);
export const readDropboxClientDocument = options => signing.read(options);
export const checkAndPickupDropboxSignature = options => signing.checkAndPickup(options);
export const listDropboxPendingLinks = options => signing.list(options);
export const deleteDropboxSigningLink = options => signing.remove(options);
export const submitDropboxClientSignature = submitAppleClientSignature;
