// SPDX-License-Identifier: AGPL-3.0-only
import {MAX_PENDING_CHECKS} from './pending.mjs';

const DOOR_ORIGIN = 'https://rapier.website';

export function hostEntries({provider, links, doorOrigin = DOOR_ORIGIN}) {
	return links.map(link => ({
		id: link.id,
		senderToken: link.senderToken,
		origin: provider === 'cloudflare' ? String(link.workerOrigin || '').replace(/\/+$/, '') : String(doorOrigin).replace(/\/+$/, ''),
		filename: link.filename,
		expiresAt: Number(link.expiresAt),
	}));
}

export async function handPendingToHost({targets, lists, keep, fetch, doorOrigin = DOOR_ORIGIN}) {
	if (typeof keep !== 'function') return null;
	const entries = [];
	let signedIn = 0;
	for (const [provider, target] of Object.entries(targets)) {
		if (!target) continue;
		signedIn += 1;
		try {
			entries.push(...hostEntries({provider, links: await lists[provider]({target, fetch}), doorOrigin}));
		} catch {
			return null;
		}
	}
	return signedIn ? keep(entries.slice(0, MAX_PENDING_CHECKS)) : null;
}
