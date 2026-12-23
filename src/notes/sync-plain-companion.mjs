// SPDX-License-Identifier: AGPL-3.0-only
import {createPlainSession} from './sync-plain-session.mjs';
import {readICloudNotes} from './sync-icloud-read.mjs';
import {deviceLabel} from './sync-device.mjs';
import {createCompanionPlainStore, companionGitHubPlace, companionRefusal} from './plain-companion.mjs';
import {readSyncState} from './sync-state.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});
const ID = /^[a-f0-9]{32}$/, CORE_PLACE = /^companion:([a-f0-9]{32}):([a-f0-9]{32}):notes$/;
const SERVICES = ['cloudflare', 'icloud', 'dropbox', 'drive', 'onedrive', 'webdav', 's3', 'r2', 'workspace', 'github'];

export function createPlainCompanionSession({folder, call, personal = null, now = Date.now} = {}) {
	if (!folder || typeof call !== 'function') throw fail('config', 'rapier sync needs this device\'s app.');
	const device = () => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(folder.deviceId || '') && folder.deviceId !== 'files' ? folder.deviceId : 'rapier';
	function savedConnection(kept) {
		if (kept?.provider !== 'companion') return null;
		if (typeof kept.place === 'string' && kept.place.startsWith('[')) {
			const github = companionGitHubPlace(kept.place);
			return Object.freeze({...github, github: true, enabled: true, connectionId: kept.connectionId});
		}
		const core = CORE_PLACE.exec(kept.place || '');
		if (!core && !ID.test(kept.place || '')) throw fail('connection', 'the sync folder changed.');
		return Object.freeze({place: kept.place, destination: core ? core[1] : kept.place, marker: core?.[2], caseInsensitive: kept.caseInsensitive, enabled: !!core, connectionId: kept.connectionId, readOnly: kept.readOnly === true});
	}
	const session = async (destination, guard, connectionId) => {
		const status = await call('plain.status', {}); guard?.();
		if (typeof status?.outbox !== 'boolean' || !Array.isArray(status?.destinations)) throw fail('response', 'rapier sync answered in an unreadable form.');
		const found = status.destinations.filter(row => row?.id === destination);
		if (found.length !== 1 || !ID.test(found[0].marker || '') || !SERVICES.includes(found[0].service)) throw fail('connection', 'the approved sync destination changed.');
		let store;
		if (found[0].service === 'github') {
			if (!status.outbox) throw fail('capability', 'this GitHub destination needs the negotiated immutable batch transport.');
			const observe = async (operation, args) => {
				let value;
				try { value = await call(operation, args); }
				catch (error) { guard?.(); throw companionRefusal(error); }
				guard?.(); return value;
			};
			const initialResume = await observe('resume', {destination, area: 'notes'});
			const initialCensus = await observe('plain.github.census', {destination});
			store = createCompanionPlainStore({call, destination, marker: found[0].marker, service: found[0].service, outbox: true,
				place: initialCensus?.place, initialCensus, initialResume});
		} else store = createCompanionPlainStore({call, destination, marker: found[0].marker, service: found[0].service, outbox: status.outbox});
		const plain = createPlainSession({folder, store, provider: 'companion', place: status.outbox ? store.place : destination,
			device: device(), deviceLabel: deviceLabel({android: true}), personal, now, guard, connectionId});
		return activePlain = store.readOnly ? Object.freeze({...plain, syncNow: async () => {
			await store.beginPoll?.();
			try {
				const read = await readICloudNotes({folder, store, guard: async () => guard?.()});
				return {state: 'synced', synced: true, readOnly: true, read, held: [], media: {held: []}, cards: {held: []}, conflicts: 0};
			} finally { store.endPoll?.(); }
		}}) : plain;
	};
	const isUnavailable = error => (error?.refused || /\(([A-Z_]{1,32})\)$/.exec(String(error?.message || ''))?.[1]) === 'UNAVAILABLE';
	const absentCompanion = async () => (await call('status', {}).catch(() => null))?.state === 'absent';
	const retireCall = async (operation, args) => {
		try { return await call(operation, args); }
		catch (error) {
			if (!isUnavailable(error) || !await absentCompanion()) throw error;
			if (operation === 'pause') return {};
			if (operation === 'plain.outbox.list') return {jobs: [], retirements: []};
			if (operation === 'plain.outbox.retire') return {retired: true, operationId: args.operationId, sha256: args.sha256};
			if (operation === 'plain.outbox.ack') return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
			throw error;
		}
	};
	const cleanupSession = (kept, guard, retiring = false) => {
		const transport = retiring ? retireCall : call;
		return createPlainSession({folder, provider: 'companion', place: kept.place,
			store: !kept.enabled ? {pause: () => transport('pause', {})} : kept.github
				? createCompanionPlainStore({call: transport, destination: kept.destination, marker: kept.marker, service: 'github', outbox: true, place: kept.place})
				: {...createCompanionPlainStore({call: transport, destination: kept.destination, marker: kept.marker, outbox: true, readOnly: kept.readOnly === true}), caseInsensitive: kept.caseInsensitive},
			device: device(), deviceLabel: deviceLabel({android: true}), personal, now, guard, connectionId: kept.connectionId});
	};
	let running = null, activePlain = null, epoch = 0, closing = null, closingKind = null, stopping = null, bound = null;
	let handoffs = Promise.resolve();
	const observing = new Set(), localWork = new Set();
	const active = ticket => { if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes, and what waits to upload, are kept.'); };
	const once = fn => { if (running || closing || stopping) throw fail('busy', 'let the current sync finish.'); const ticket = epoch; return running = Promise.resolve().then(() => { active(ticket); return fn(ticket); }).finally(() => { running = null; activePlain = null; }); };
	const stop = () => {
		epoch++;
		if (stopping) return stopping;
		const paused = Promise.resolve().then(() => activePlain?.pause()).catch(async error => {
			if (isUnavailable(error) && await absentCompanion()) return;
			throw error;
		});
		const drain = Promise.allSettled([Promise.resolve(paused), running?.catch(() => {}), ...observing, ...localWork]).then(([result]) => { if (result.status === 'rejected') throw result.reason; });
		stopping = drain;
		const finished = () => { if (stopping === drain) stopping = null; };
		drain.then(finished, finished);
		return drain;
	};
	function connection() {
		const remember = !closing && !stopping;
		const reading = (async () => {
			const current = savedConnection((await readSyncState(folder)).plain);
			if (remember) bound ||= current;
			return current;
		})();
		observing.add(reading);
		const finished = () => observing.delete(reading);
		reading.then(finished, finished);
		return reading;
	}
	function handoffLocal() {
		if (closing || stopping) return Promise.reject(fail('cancelled', 'sync is paused; local work is kept.'));
		const ticket = epoch, expected = bound && {...bound}, observed = connection();
		const work = async () => {
			const kept = await observed; active(ticket);
			if (expected && kept && (kept.place !== expected.place || kept.connectionId !== expected.connectionId)) throw fail('connection', 'the sync folder changed.');
			if (!kept?.enabled || kept.readOnly) return {queued: false, state: 'saved'};
			for (;;) {
				active(ticket);
				if (running) { await running.catch(() => {}); continue; }
				return once(async () => {
					const current = await connection(); active(ticket);
					if (!current || current.place !== kept.place || current.connectionId !== kept.connectionId) throw fail('connection', 'the sync folder changed.');
					activePlain = cleanupSession(kept, () => active(ticket));
					return activePlain.handoffLocal();
				});
			}
		};
		const task = handoffs.then(work, work); handoffs = task.catch(() => {}); localWork.add(task);
		const finished = () => localWork.delete(task); task.then(finished, finished);
		return task;
	}
	function retire(kind) {
		if (closing && closingKind === kind) return closing;
		const previous = closing;
		let expected = bound && {...bound};
		const drain = stop(), ticket = epoch;
		const current = kind === 'forget' ? () => {} : () => active(ticket);
		closingKind = kind;
		const retiring = (async () => {
			await drain;
			if (previous) await previous.catch(error => { if (error.code !== 'cancelled') throw error; });
			current();
			expected ||= bound && {...bound};
			const kept = await connection(); current();
			if (kept && expected && (kept.place !== expected.place || kept.connectionId !== expected.connectionId)) throw fail('connection', 'the sync folder changed.');
			if (kept && (kind === 'forget' || kept.enabled)) {
				const plain = cleanupSession(kept, current, true);
				if (kind === 'forget') await plain.forget({connectionId: kept.connectionId});
				else if (kind === 'pause') await plain.pause();
				else await plain.lock();
				current();
			}
			if (kind === 'forget') bound = null;
		})().finally(() => { if (closing === retiring) { closing = null; closingKind = null; } });
		closing = retiring; return retiring;
	}
	return Object.freeze({
		handoffLocal,
		async places() {
			const answer = await call('plain.status', {});
			if (!answer || typeof answer.offered !== 'boolean' || typeof answer.outbox !== 'boolean' || !Array.isArray(answer.destinations)) throw fail('response', 'rapier sync answered in an unreadable form.');
			const places = answer.destinations.map(row => {
				if (!ID.test(row?.id || '') || !ID.test(row?.marker || '') || !SERVICES.includes(row?.service)) throw fail('response', 'rapier sync answered in an unreadable form.');
				return Object.freeze({id: row.id, service: row.service, marker: row.marker});
			});
			return Object.freeze({offered: answer.offered, places});
		},
		async connection() { const kept = await connection(); return kept ? Object.freeze({place: kept.destination}) : null; },
		connect(place) {
			if (!ID.test(place || '')) throw fail('connection', 'choose a folder rapier sync set up.');
			return once(async ticket => {
				const plain = await session(place, () => active(ticket)), accepted = await plain.connect(); active(ticket);
				bound = {place: accepted.place, connectionId: accepted.connectionId};
				return plain.syncNow();
			});
		},
		async pending() { const kept = await connection(); return kept ? cleanupSession(kept, () => {}).pending() : {notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0}; },
		syncNow({onProgress = null} = {}) {
			return once(async ticket => {
				const kept = await connection(); active(ticket);
				if (!kept) throw fail('connection', 'connect this folder first.');
				return (await session(kept.destination, () => active(ticket), kept.connectionId)).syncNow({onProgress});
			});
		},
		syncHistory(options = {}) { return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).syncHistory(options);
		}); },
		readNoteHistory(options = {}) { return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).readNoteHistory(options);
		}); },
		restoreNoteHistoryMedia(options = {}) { return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).restoreNoteHistoryMedia(options);
		}); },
		removedNotes(options = {}) { return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).removedNotes(options);
		}); },
		restoreRemovedNote(target) { target = structuredClone(target); return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).restoreRemovedNote(target);
		}); },
		async conflicts() { const kept = await connection(); return kept ? cleanupSession(kept, () => {}).conflicts() : []; },
		mediaChoice(target) { target = structuredClone(target); return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).mediaChoice(target);
		}); },
		resolve(choice) { choice = structuredClone(choice); return once(async ticket => {
			const kept = await connection(); active(ticket);
			if (!kept) throw fail('connection', 'connect this folder first.');
			return (await session(kept.destination, () => active(ticket), kept.connectionId)).resolve(choice);
		}); },
		lock: () => retire('lock'),
		pause: () => retire('pause'),
		forget: () => retire('forget'),
	});
}
