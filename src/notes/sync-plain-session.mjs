// SPDX-License-Identifier: AGPL-3.0-only
import {createReplicaSession} from './sync-replica-session.mjs';
import {createProviderMetadata} from './sync-provider-metadata.mjs';

export const PLAIN_PROVIDERS = Object.freeze(['cloudflare', 'dropbox', 'drive', 'onedrive', 'webdav', 's3', 'companion', 'folder', 'workspace', 'github', 'icloud']);
const fail = (code, message) => Object.assign(new Error(message), {code});
const DEVICE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PLACE = /^[^\x00-\x1f\x7f]{1,1024}$/;
const COMPANION_PLACE = /^[^\x00-\x1f\x7f]{1,4096}$/;

export function plainRecord({provider, place, device, destination, binding, caseInsensitive, readOnly}) {
	if (!PLAIN_PROVIDERS.includes(provider)) throw fail('connection', 'choose where your files are kept.');
	const validPlace = typeof place === 'string' && (provider === 'companion'
		? COMPANION_PLACE.test(place) && place.isWellFormed() && new TextEncoder().encode(place).length <= 4096
		: PLACE.test(place));
	if (!validPlace) throw fail('connection', 'choose the folder for your files.');
	if (!DEVICE.test(device || '') || device === 'files') throw fail('connection', 'this device has no sync name.');
	if (destination !== undefined && !/^[a-f0-9]{64}$/.test(destination)) throw fail('connection', 'the sync folder changed.');
	return Object.freeze({...(destination ? {destination} : {}), ...(binding ? {binding: structuredClone(binding)} : {}),
		...(provider === 'companion' && place.startsWith('companion:') && caseInsensitive === false ? {caseInsensitive} : {}),
		...(readOnly === true ? {readOnly} : {}), layout: 'plain', provider, place, device});
}

export function createPlainSession({folder, store, provider, place, device, deviceLabel = '', media = true, cards = true, personal = null, now = Date.now, guard = () => {}, connectionId, destination, binding}) {
	const record = plainRecord({provider, place, device, destination, binding, caseInsensitive: store?.caseInsensitive, readOnly: store?.readOnly === true});
	if (!folder || !store) throw fail('config', 'sync needs the folder and its store.');
	const mappingDisk = createProviderMetadata({folder, provider}).disk;
	return createReplicaSession({folder, store, record, connectionId, deviceLabel, media, cards, personal, now, guard, mappingDisk});
}
