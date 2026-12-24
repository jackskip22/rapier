// SPDX-License-Identifier: AGPL-3.0-only
import {listApplePendingLinks} from './apple.mjs';
import {listMicrosoftPendingLinks} from './microsoft.mjs';
import {listDropboxPendingLinks} from './dropbox.mjs';
import {listCloudflarePendingLinks} from './cloudflare.mjs';

export const MAX_PENDING_CHECKS = 20;
const DOOR_ORIGIN = 'https://rapier.website';
const LISTS = Object.freeze({icloud: listApplePendingLinks, onedrive: listMicrosoftPendingLinks, dropbox: listDropboxPendingLinks, cloudflare: listCloudflarePendingLinks});

export async function checkPendingSigning({provider, target, doorOrigin = DOOR_ORIGIN, fetch: fetchFn = globalThis.fetch, ...options} = {}) {
	const list = LISTS[provider];
	if (!list) throw new TypeError('Unknown signing provider.');
	const links = (await list({target, fetch: fetchFn, ...options})).slice(0, MAX_PENDING_CHECKS);
	const door = String(doorOrigin).replace(/\/+$/, '');
	const rows = [];
	for (const link of links) {
		const origin = provider === 'cloudflare' ? String(link.workerOrigin).replace(/\/+$/, '') : door;
		const res = await fetchFn(`${origin}/signature/s/${link.id}`, {headers: {'X-Rapier-Sender': link.senderToken}});
		const status = res.status === 404 ? 'Expired' : res.status === 403 ? 'Denied' : !res.ok ? 'Unknown' : (await res.json().catch(() => null))?.status === 'Signed' ? 'Signed' : 'Waiting';
		rows.push({id: link.id, provider, filename: link.filename, expiresAt: link.expiresAt, status});
	}
	return rows;
}
