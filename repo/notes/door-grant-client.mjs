// SPDX-License-Identifier: AGPL-3.0-only
import {createRememberedDevice} from './sync-device.mjs';

export const DEFAULT_DOOR_ORIGIN = 'https://mcp.rapier.website';

const fail = (code, message) => Object.assign(new Error(message), {code});
const cleanOrigin = value => {
	const text = String(value || DEFAULT_DOOR_ORIGIN).trim().replace(/\/+$/, '');
	const url = URL.parse(text);
	if (!url || url.username || url.password || url.search || url.hash ||
		(url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
		throw fail('config', 'the door address is invalid.');
	return url.origin;
};

const publicStatus = row => row ? Object.freeze({
	granted: true,
	code: row.paired ? null : (row.code || null),
	ownerBound: row.ownerBound === true,
	paired: row.paired === true,
}) : Object.freeze({granted: false, code: null, ownerBound: false, paired: false});

export function createDoorGrantClient({storage = null, fetch: fetchFn} = {}) {
	const remembered = storage && storage.available !== false ? createRememberedDevice({storage}) : null;
	let held = null, loadedFor = null;

	const bindingOf = connection => JSON.stringify({
		kind: 'rapier-door-grant',
		provider: connection.provider,
		place: connection.place,
		connectionId: connection.connectionId || '',
	});

	async function load(connection) {
		if (!connection?.provider || !connection?.place) { held = null; loadedFor = null; return null; }
		const key = bindingOf(connection);
		if (held && loadedFor === key) return held;
		if (!remembered) { held = null; loadedFor = key; return null; }
		try {
			const restored = await remembered.read(key);
			if (restored?.data?.grantId && restored.data.revokeToken && restored.data.connectionId === (connection.connectionId || '')) {
				held = {...restored.data}; loadedFor = key;
				return held;
			}
		} catch {}
		held = null; loadedFor = key;
		return null;
	}

	async function save(connection, record) {
		const key = bindingOf(connection);
		held = record ? {...record} : null;
		loadedFor = key;
		if (!remembered) return;
		try {
			if (record) await remembered.keep(key, record);
			else await remembered.forget();
		} catch {}
	}

	async function postJson(url, body) {
		if (typeof fetchFn !== 'function') throw fail('network', 'the door could not be reached.');
		let response;
		try {
			response = await fetchFn(url, {
				method: 'POST',
				credentials: 'include',
				headers: {'Content-Type': 'application/json'},
				body: JSON.stringify(body),
			});
		} catch {
			throw fail('network', 'the door could not be reached. your notes are unchanged.');
		}
		let data = null;
		try { data = await response.json(); } catch {}
		if (!response.ok) throw fail(data?.error || 'door', data?.message || 'the door refused the request.');
		return data || {};
	}

	return Object.freeze({
		localStatus(connection) {
			if (!connection || !held || loadedFor !== bindingOf(connection)) return publicStatus(null);
			return publicStatus(held);
		},
		async status(connection, {doorOrigin, refresh = false} = {}) {
			const record = await load(connection);
			if (!record) return publicStatus(null);
			if (refresh) {
				try {
					const origin = cleanOrigin(doorOrigin || record.doorOrigin);
					const remote = await postJson(origin + '/notes/status', {grantId: record.grantId, revokeToken: record.revokeToken});
					if (!remote.granted) { await save(connection, null); return publicStatus(null); }
					const updated = {...record, code: remote.code || null, ownerBound: remote.ownerBound === true, paired: remote.paired === true};
					await save(connection, updated);
					return publicStatus(updated);
				} catch {}
			}
			return publicStatus(record);
		},
		async grant({connection, payload, doorOrigin} = {}) {
			if (!connection?.provider || !connection?.place) throw fail('connection', 'connect sync first.');
			const origin = cleanOrigin(doorOrigin);
			const existing = await load(connection);
			if (existing?.grantId && existing?.revokeToken) {
				await postJson(origin + '/notes/revoke', {grantId: existing.grantId, revokeToken: existing.revokeToken}).catch(() => {});
				await save(connection, null);
			}
			const answer = await postJson(origin + '/notes/grant', payload);
			if (!answer?.granted || typeof answer.grantId !== 'string' || typeof answer.revokeToken !== 'string')
				throw fail('door', 'the door did not confirm agent access.');
			const next = {
				grantId: answer.grantId,
				revokeToken: answer.revokeToken,
				connectionId: connection.connectionId || '',
				doorOrigin: origin,
				code: answer.code || null,
				ownerBound: answer.ownerBound === true,
				paired: answer.paired === true,
			};
			await save(connection, next);
			return publicStatus(next);
		},
		async revoke({connection, doorOrigin, quiet = false} = {}) {
			const record = connection ? await load(connection) : held;
			if (!record) return publicStatus(null);
			const origin = cleanOrigin(doorOrigin || record.doorOrigin);
			try {
				await postJson(origin + '/notes/revoke', {grantId: record.grantId, revokeToken: record.revokeToken});
			} catch (error) {
				if (!quiet) throw error;
			}
			if (connection) await save(connection, null);
			else { held = null; loadedFor = null; if (remembered) await remembered.forget().catch(() => {}); }
			return publicStatus(null);
		},
	});
}
