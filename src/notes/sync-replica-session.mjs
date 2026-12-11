// SPDX-License-Identifier: AGPL-3.0-only
import {plainIgnoredName} from './plain-store.mjs';
import {replica, readReplicaJournal} from './sync-replica.mjs';
import {readSyncState, readSyncStateBytes, readSyncStateFrozen, updateSyncState, lockedSyncBoundary} from './sync-state.mjs';
import {plainConflicts, writePlainNote} from './sync-plain-conflicts.mjs';
import {plainMediaChoice, resolvePlainMedia} from './sync-plain-media.mjs';
import {withWikiPictures} from './plain-wiki-pictures.mjs';
import {isNoteFile, isMarkdownNote, isAttachmentName, cleanAgent, cleanRemind} from './model.mjs';
import {validRecordingName, recordingsOf} from './audio.mjs';
import {recordingStem} from './recording-files.mjs';
import {markTrashed} from './trash.mjs';
import {sha256} from './integrity.mjs';
import {manifestName, parseCanonical} from './history.mjs';
import {decodePersonalSettings, encodePersonalSettingsWithAssets, PERSONAL_SETTINGS_INLINE_CAP} from './personal.mjs';
import {syncNoteHistory, readSyncedNoteHistory, restoreSyncedHistoryMedia, listSyncedRemovedNotes, restoreSyncedRemovedNote} from './sync-history.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const ROOT = '.rapier-sync-core/', CARDS = '.rapier-cards.json', SETTINGS = '.rapier-settings.json', SETTINGS_AREA = '.rapier-settings';
const fold = s => s.normalize('NFC').toLowerCase();
const nextCardAt = (clock, prev = 0) => { const n = Number(clock), t = Number.isFinite(n) ? Math.trunc(n) : 0; return Math.min(Number.MAX_SAFE_INTEGER, Math.max(t, prev < Number.MAX_SAFE_INTEGER ? prev + 1 : Number.MAX_SAFE_INTEGER)); };
const BUILTIN_COLLAPSED = Object.freeze({skills: true, pinned: false, others: false, archive: true, trash: true});
const REMIND_MAX_DATE = 8_640_000_000_000_000;
const FIELDS = ['pinned', 'colour', 'category', 'archived', 'order'];
const SPARSE_NOTE_FIELDS = ['skill', 'kind', 'agent', 'remind', 'remindDone', 'remindDoneFor', 'remindSnoozedUntil', 'by', 'writers'];
const sameAgent = (a, b) => (!a && !b) || (!!a && !!b && a.by === b.by && a.at === b.at);
const hasNonDefaultCollapsed = col => !!col && Object.entries(BUILTIN_COLLAPSED).some(([k, def]) => (col[k] ?? def) !== def);
const notices = {config: 'a plain-files sync needs the folder and its store.', connection: 'the plain-files connection changed.', busy: 'let the current sync finish.', cancelled: 'sync stopped. your notes, and what waits to upload, are kept.'};
const fail = (code, name = '', message = notices[code] || code) => Object.assign(new Error(message), {code, file: name});
function same(a, b) { if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const media = name => /^(attachments|audio)\//.test(name);
const settingsAsset = name => /^\.rapier-settings\/[a-f0-9]{64}$/.test(name);
function boundReminder(row) {
	const remind = cleanRemind(row?.remind);
	if (!remind) return null;
	const remindDoneFor = JSON.stringify(remind);
	const bound = row?.remindDoneFor === remindDoneFor;
	const done = bound && Number.isSafeInteger(row.remindDone) && row.remindDone > 0 && row.remindDone <= REMIND_MAX_DATE ? row.remindDone : 0;
	const snoozed = bound && Number.isSafeInteger(row.remindSnoozedUntil) && row.remindSnoozedUntil > done && row.remindSnoozedUntil <= REMIND_MAX_DATE ? row.remindSnoozedUntil : 0;
	return {
		remind,
		...(done > 0 ? {remindDone: done} : {}),
		...(done > 0 || snoozed > 0 ? {remindDoneFor} : {}),
		...(snoozed > 0 ? {remindSnoozedUntil: snoozed} : {}),
	};
}
const fields = row => {
	const agent = cleanAgent(row?.agent), rem = boundReminder(row);
	return {
		pinned: row?.pinned === true,
		colour: row?.colour || '',
		category: row?.category || '',
		archived: row?.archived === true,
		order: row?.order || '',
		...(row?.skill === true ? {skill: true} : {}),
		...(typeof row?.kind === 'string' && row.kind ? {kind: row.kind} : {}),
		...(agent ? {agent} : {}),
		...(rem || {}),
	};
};
const sameFields = (a, b) => !!a && !!b && (a.pinned === true) === (b.pinned === true) && (a.colour || '') === (b.colour || '') && (a.category || '') === (b.category || '') && (a.archived === true) === (b.archived === true) && (a.order || '') === (b.order || '') && (a.skill === true) === (b.skill === true) && (a.kind || '') === (b.kind || '') && sameAgent(cleanAgent(a.agent), cleanAgent(b.agent)) && equal(boundReminder(a), boundReminder(b));
const sameStringList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const samePlace = (a, b) => !!a && !!b && ['provider', 'place', 'destination'].every(key => a[key] === b[key]) && equal(a.binding, b.binding);
const sameConnection = (a, b) => samePlace(a, b) && ['device', 'connectionId'].every(key => a[key] === b[key]);

export function createReplicaSession({folder, store: given, record, connectionId, deviceLabel = '', media: includeMedia = true, cards: includeCards = true, personal = null, settingsInlineCap = PERSONAL_SETTINGS_INLINE_CAP, now = Date.now, guard: parentGuard = () => {}, mappingDisk}) {
	const ownLabel = typeof deviceLabel === 'string' ? deviceLabel.trim().slice(0, 64) : '';
	const includeSettings = Boolean(personal && typeof personal.snapshot === 'function' && typeof personal.commit === 'function');
	if (!folder || !given || !record) throw fail('config');
	const store = withWikiPictures(given, {disk: mappingDisk}), transports = new Set([store]);
	let admittedPlace;
	const rememberPlace = () => { if (admittedPlace === undefined) try { admittedPlace = store.place; } catch {} return admittedPlace; };
	rememberPlace();
	let epoch = 0, running = null, historyRunning = null, historyEpoch = 0, bound = connectionId, core = null, coreSlot = null, handoffs = Promise.resolve(), queuedHandoff = null;
	let cachedCardsPrior = null, cachedCardsParsed = null, observedGeneration = folder.owner?.contentGeneration ?? 0;
	const active = async ticket => { await parentGuard(); if (ticket !== epoch) throw fail('cancelled'); };
	const withFolderLock = fn => typeof folder?.locks?.request === 'function'
		? folder.locks.request('rapier-notes-sync:' + (folder.scope || 'notes'), () => fn())
		: fn();
	const once = (work, join = false, {lowPriority = false} = {}) => {
		if (running && !lowPriority && historyRunning) {
			historyEpoch++;
			const priorHistory = historyRunning;
			return priorHistory.catch(() => {}).then(() => once(work, join));
		}
		if (running) return join ? running : Promise.reject(fail('busy'));
		const ticket = epoch, histTicket = lowPriority ? ++historyEpoch : 0;
		const task = Promise.resolve().then(() => withFolderLock(() => work(ticket, histTicket)));
		running = task.finally(() => { if (historyRunning === running) historyRunning = null; running = null; transports.clear(); transports.add(store); });
		if (lowPriority) historyRunning = running;
		return running;
	};
	async function stop() {
		epoch++;
		queuedHandoff = null;
		const results = await Promise.allSettled([...transports].map(remote => Promise.resolve().then(() => remote.pause?.())).concat(running ? [running.catch(() => {})] : []));
		const failed = results.find(row => row.status === 'rejected');
		if (failed) throw failed.reason;
	}
	async function retire(snapshot, names, guard, keepUnknown = false, place = () => given.place) {
		const check = async () => { await guard(); if (snapshot.place && place() !== snapshot.place) throw fail('destination'); };
		await check(); await store.pause?.(); await check();
		const selected = name => !names || names.includes(name), ids = new Map(), known = new Map(), fenced = new Set();
		for (const [name, row] of Object.entries(snapshot.pending || {})) { known.set(row.id, row.hash); if (selected(name)) ids.set(row.id, row.hash); }
		for (const [id, row] of Object.entries(snapshot.outcomes || {})) { known.set(id, row.operation.hash); if (!row.acknowledged && selected(row.name)) ids.set(id, row.operation.hash); }
		if (typeof given.outbox === 'function') for (const row of await given.outbox()) {
			if (!selected(row.area === 'notes' ? row.name : row.area + '/' + row.name)) continue;
			if (known.has(row.operationId) && known.get(row.operationId) !== row.sha256) throw fail('authority');
			if (row.state === 'acknowledged') { ids.delete(row.operationId); continue; }
			if (!known.has(row.operationId) && !keepUnknown) throw fail('authority');
			ids.set(row.operationId, row.sha256);
			if (row.state === 'retired') fenced.add(row.operationId);
		}
		await check();
		if (typeof given.retireOutbox !== 'function') {
			if (ids.size && (typeof given.outbox === 'function' || typeof given.enqueue === 'function')) throw fail('capability');
			return [];
		}
		for (const [id, hash] of ids) {
			if (fenced.has(id)) continue;
			await check(); if (await given.retireOutbox(id, hash) !== true) throw fail('retire'); await check();
		}
		return [...ids.keys()].filter(id => known.has(id));
	}
	async function retireConnection(connectionId, keepUnknown = false) {
		await stop(); const ticket = epoch, saved = (await readSyncState(folder)).plain;
		if (!saved) return null;
		if (!keepUnknown && connectionId === undefined && typeof bound === 'string' && bound &&
			typeof saved.connectionId === 'string' && saved.connectionId && saved.connectionId !== bound) return null;
		if (bound !== undefined && saved.connectionId !== bound || connectionId !== undefined && saved.connectionId !== connectionId || !samePlace(saved, record)) throw fail('connection');
		const ctx = await context(ticket); core = await ensureCore(ctx);
		const journal = core.snapshot(), place = () => saved.binding?.storePlace ?? rememberPlace();
		const kept = keepUnknown && journal.place && place() !== journal.place;
		const ids = kept ? [] : await retire(journal, null, ctx.guard, keepUnknown, place); if (ids.length) await core.retire(ids);
		coreSlot = null;
		return {saved, guard: ctx.guard};
	}
	async function context(ticket, connectionMessage) {
		await active(ticket);
		const saved = (await readSyncState(folder)).plain;
		if (!samePlace(saved, record) || bound !== undefined && bound !== saved.connectionId) throw fail('connection', '', connectionMessage);
		bound = saved.connectionId;
		const connectionGuard = async () => {
			await active(ticket);
			if (!sameConnection((await readSyncStateFrozen(folder.store)).plain, saved)) throw fail('connection');
			await active(ticket);
		};
		const frozenState = await readSyncStateFrozen(folder.store);
		const lockedFiles = frozenState.lockedFiles || [];
		const lockedSerial = JSON.stringify(lockedFiles);
		const noLocked = lockedFiles.length === 0 && !folder.store.deviceOnly;
		const locked = await lockedSyncBoundary(folder, connectionGuard), guard = locked.guard;
		const privacy = {
			allows: name => {
				if ((!includeMedia && media(name)) || (!includeCards && name === CARDS) || (!includeSettings && (name === SETTINGS || settingsAsset(name)))) return false;
				if (name === SETTINGS || settingsAsset(name)) return true;
				return noLocked ? true : locked.allows(name);
			},
		};
		await guard();
		function guarded(target, area = '', allowHiddenAreas = false) {
			transports.add(target);
			return new Proxy({}, {get(_target, key) {
				if (key === 'place') return target === store ? given.place : target.place;
				if (key === 'area') return (includeMedia || includeSettings || allowHiddenAreas) && typeof target.area === 'function' ? name => {
					if (!includeMedia && name !== SETTINGS_AREA && !String(name || '').startsWith('.rapier/')) throw fail('locked', String(name || ''));
					if (name === SETTINGS_AREA && !includeSettings) throw fail('locked', String(name || ''));
					return guarded(target.area(name), name + '/', allowHiddenAreas);
				} : undefined;
				const value = target[key];
				if (typeof value !== 'function') return value;
				return async (...args) => {
					await guard();
					for (const name of key === 'move' ? args.slice(0, 2) : ['get', 'put', 'remove', 'observeCreate'].includes(key) ? [args[0]] : []) {
						const check = privacy.allows(area + name);
						if (!(typeof check === 'boolean' ? check : await check)) throw fail('locked', area + name);
					}
					const result = await value.apply(target, args); await guard();
					if (key === 'locate' && result) {
						const check = privacy.allows(area + result.name);
						if (!(typeof check === 'boolean' ? check : await check)) throw fail('locked', area + result.name);
					}
					if (key !== 'list') return result;
					if (noLocked && includeMedia && includeCards && includeSettings) return result;
					const allowed = [];
					for (const row of result) {
						const check = privacy.allows(area + row.name);
						if (typeof check === 'boolean' ? check : await check) allowed.push(row);
					}
					return allowed;
				};
			}});
		}
		return {saved, privacy, guard, remote: guarded(store), historyRemote: guarded(store, '', true), lockedSerial};
	}
	async function allowedBy(privacy, name) {
		const check = privacy.allows(name);
		return typeof check === 'boolean' ? check : await check;
	}
	async function physical(privacy, guard, known, removedMedia = null) {
		await guard();
		const seenGen = folder.owner?.contentGeneration ?? 0;
		const snapshot = await folder.read(), out = {};
		observedGeneration = seenGen;
		for (const [name, entry] of Object.entries(snapshot.index.notes)) {
			if (entry.trashed || plainIgnoredName(name) || !await allowedBy(privacy, name)) continue;
			const revision = /^sha256:([0-9a-f]{64})$/.exec(entry.revision || '');
			if (revision) { out[name] = {hash: revision[1]}; continue; }
			const bytes = await folder.store.read(name);
			if (!(bytes instanceof Uint8Array)) throw fail('changed', name);
			out[name] = {hash: await sha256(bytes), bytes};
		}
		const audioList = await folder.store.list('audio'), unkeptAudio = new Set();
		if (audioList.length) {
			const markers = (await folder.store.list()).filter(entry => entry.endsWith('.json') && recordingStem(entry));
			let linkedAudio = null;
			for (const file of markers) {
				let marker; try { const raw = await folder.store.read(file); marker = raw && JSON.parse(td.decode(raw)); } catch {}
				if (!marker || marker.state === 'recording' || !validRecordingName(marker.name) || known['audio/' + marker.name]) continue;
				if (!linkedAudio) {
					linkedAudio = new Set();
					for (const [note, entry] of Object.entries(snapshot.index.notes)) {
						if (entry.trashed) continue;
						const body = out[note]?.bytes || await folder.store.read(note);
						if (body) try { for (const row of recordingsOf(td.decode(body))) linkedAudio.add(row.name); } catch {}
					}
				}
				if (!linkedAudio.has(marker.name)) unkeptAudio.add(marker.name);
			}
		}
		const revivals = new Set(snapshot.index.assetRevivals || []), tombstoned = new Set();
		for (const [id, row] of Object.entries(snapshot.index.assetTombstones || {})) {
			if (row?.file && row.content && !revivals.has(id)) tombstoned.add(row.file.normalize('NFC').toLowerCase() + ':' + row.content);
		}
		for (const [area, names] of [['attachments', await folder.store.list('attachments')], ['audio', audioList]]) for (const name of names) {
			if (plainIgnoredName(name) || !(area === 'audio' ? validRecordingName(name) && !unkeptAudio.has(name) : isAttachmentName(name)) || !await allowedBy(privacy, area + '/' + name)) continue;
			const path = area + '/' + name;
			if (known[path] && !tombstoned.has(path.normalize('NFC').toLowerCase() + ':' + known[path])) { out[path] = {hash: known[path]}; continue; }
			const bytes = await folder.store.read(path);
			if (!(bytes instanceof Uint8Array)) throw fail('changed', path);
			const fileHash = await sha256(bytes);
			if (!known[path] && removedMedia?.[await sha256(path)] === fileHash) {
				if (await folder.removeSyncedMedia(path, fileHash, {guard})) continue;
				continue;
			}
			out[path] = {hash: fileHash};
		}
		await guard(); return {snapshot, files: out};
	}
	const pendingArrivals = new Map();
	async function cardBytes(snapshot, prior, privacy, uncheckpointedPulls = null, editedNotes = null, {awaitingFirstCards = false, connectionId: activeConnectionId = null} = {}) {
		let old = {notes: {}, sections: {at: 0, list: []}};
		if (prior) {
			if (cachedCardsPrior && same(prior, cachedCardsPrior)) old = cachedCardsParsed;
			else {
				try { old = JSON.parse(td.decode(prior)); } catch { return prior; }
				if (!old || Array.isArray(old) || typeof old !== 'object' || old.version !== 1 ||
					!old.notes || Array.isArray(old.notes) || typeof old.notes !== 'object' ||
					!Array.isArray(old.sections?.list) || !Number.isSafeInteger(old.sections.at)) return prior;
				cachedCardsPrior = prior.slice();
				cachedCardsParsed = old;
			}
		}
		const rawNotes = {}, oldNotes = old.notes;
		let anyFieldChanged = false;
		for (const [name, entry] of Object.entries(snapshot.index.notes)) {
			if (entry.trashed || plainIgnoredName(name)) continue;
			if (uncheckpointedPulls && uncheckpointedPulls.size && uncheckpointedPulls.has(name)) continue;
			const check = privacy.allows(name);
			if (!(typeof check === 'boolean' ? check : await check)) continue;
			const was = oldNotes[name];
			const pf = awaitingFirstCards && (!was || !was.order) && entry.pulledFrom?.connectionId === activeConnectionId ? entry.pulledFrom : null;
			if (pf && !was && typeof pf.order === 'string' && !editedNotes?.has(name) && sameFields(entry, {order: pf.order})) continue;
			const value = fields(entry);
			if (pf && typeof pf.order === 'string' && value.order === pf.order) value.order = '';
			let by = was?.by || '', writers = was?.writers ? {...was.writers} : null;
			if (ownLabel && record.device && record.device !== 'files') {
				const authoredHere = (!was && !entry.pulledFrom) || Boolean(editedNotes?.has(name));
				if (authoredHere) {
					const modAt = Number.isFinite(entry.modified) && entry.modified > 0 ? Math.trunc(entry.modified) : nextCardAt(now(), writers?.[record.device] || 0);
					by = record.device;
					writers = {...(writers || {}), [record.device]: modAt};
				}
			}
			const writerSame = (was?.by || '') === by && equal(was?.writers || null, writers);
			const unchanged = was && sameFields(was, value) && writerSame;
			if (!unchanged) anyFieldChanged = true;
			const extra = was ? Object.fromEntries(Object.entries(was).filter(([k]) => k !== 'at' && !FIELDS.includes(k) && !SPARSE_NOTE_FIELDS.includes(k)).sort(([a], [b]) => a.localeCompare(b))) : {};
			rawNotes[name] = {at: unchanged ? was.at : nextCardAt(now(), was?.at || 0), ...value, ...(by ? {by} : {}), ...(writers && Object.keys(writers).length ? {writers} : {}), ...extra};
		}
		for (const [name, row] of Object.entries(oldNotes)) {
			if (isNoteFile(name)) continue;
			const check = privacy.allows(name);
			if (typeof check === 'boolean' ? check : await check) rawNotes[name] = row;
		}
		const notes = Object.fromEntries(Object.entries(rawNotes).sort(([a], [b]) => a.localeCompare(b)));
		const list = (snapshot.index.sections || []).map(row => row.name);
		const secCollapsed = {};
		for (const row of snapshot.index.sections || []) if (row.collapsed === true) secCollapsed[row.name] = true;
		const oldSecCollapsed = {};
		if (old.sections.collapsed && typeof old.sections.collapsed === 'object' && !Array.isArray(old.sections.collapsed)) {
			for (const [k, v] of Object.entries(old.sections.collapsed)) if (v === true) oldSecCollapsed[k] = true;
		}
		const sectionsUnchanged = sameStringList(list, old.sections.list) && equal(secCollapsed, oldSecCollapsed);
		const secExtra = Object.fromEntries(Object.entries(old.sections).filter(([k]) => k !== 'at' && k !== 'list' && k !== 'collapsed').sort(([a], [b]) => a.localeCompare(b)));
		const sections = sectionsUnchanged ? old.sections : {
			at: nextCardAt(now(), old.sections.at),
			list,
			...(Object.keys(secCollapsed).length ? {collapsed: secCollapsed} : {}),
			...secExtra,
		};
		const nonDefaultCollapsed = {};
		for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
			const cur = snapshot.index.collapsed?.[k] ?? def;
			if (cur !== def) nonDefaultCollapsed[k] = cur;
		}
		const oldNonDefaultCollapsed = {};
		if (old.collapsed && typeof old.collapsed === 'object' && !Array.isArray(old.collapsed)) {
			for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
				const prev = old.collapsed[k] ?? def;
				if (prev !== def) oldNonDefaultCollapsed[k] = prev;
			}
		}
		const collapsedUnchanged = equal(nonDefaultCollapsed, oldNonDefaultCollapsed);
		const colExtra = old.collapsed && typeof old.collapsed === 'object' && !Array.isArray(old.collapsed)
			? Object.fromEntries(Object.entries(old.collapsed).filter(([k]) => k !== 'at' && !Object.hasOwn(BUILTIN_COLLAPSED, k)).sort(([a], [b]) => a.localeCompare(b)))
			: {};
		const collapsed = collapsedUnchanged ? old.collapsed : {at: nextCardAt(now(), old.collapsed?.at || 0), ...nonDefaultCollapsed, ...colExtra};
		const oldDevices = old.devices && typeof old.devices === 'object' && !Array.isArray(old.devices) ? old.devices : null;
		if (prior && !anyFieldChanged && sectionsUnchanged && collapsedUnchanged && sameStringList(Object.keys(notes), Object.keys(oldNotes).sort())) return prior;
		const hasContent = Object.keys(notes).length > 0 || list.length > 0 || Object.keys(nonDefaultCollapsed).length > 0;
		let devices = oldDevices;
		if (ownLabel && record.device && record.device !== 'files' && (prior || hasContent)) {
			const prevDev = oldDevices?.[record.device];
			if (!prevDev || prevDev.label !== ownLabel) {
				devices = {...(oldDevices || {}), [record.device]: {label: ownLabel, at: nextCardAt(now(), prevDev?.at || 0)}};
			}
		}
		const rootExtra = Object.fromEntries(Object.entries(old).filter(([k]) => !['version', 'notes', 'sections', 'collapsed', 'devices'].includes(k)).sort(([a], [b]) => a.localeCompare(b)));
		const card = {version: 1, notes, sections, ...(collapsed ? {collapsed} : {}), ...(devices && Object.keys(devices).length ? {devices} : {}), ...rootExtra}, encoded = te.encode(JSON.stringify(card));
		cachedCardsPrior = encoded.slice();
		cachedCardsParsed = card;
		return encoded;
	}
	async function recordedCaseRename(from, to, hash, entry) {
		if (!entry?.canonicalHistory || fold(from) !== fold(to)) return false;
		const bytes = await folder.store.read('history/' + manifestName(entry.id));
		const {ledger, manifest} = parseCanonical(bytes, {noteId: entry.id, now: now()});
		if (ledger.sha256 !== entry.canonicalHistory || manifest.file !== to) throw fail('changed', to);
		const versions = manifest.versions, before = versions.findLastIndex(row => row.file === from && row.hash === hash);
		if (before < 0) return false;
		const moved = versions.findIndex((row, i) => i > before && row.file !== from);
		return versions[moved]?.reason === 'rename' && versions.slice(moved).every(row => row.file === to);
	}
	let deferCards = false, observingSettings = false;
	async function observe(r, privacy, guard, {settling = false} = {}) {
		const saved = (await readSyncStateBytes(folder.store)).state.plain;
		const snapshot = r.snapshot(), excluded = [];
		for (const name of new Set([...Object.keys(snapshot.files), ...Object.keys(snapshot.base), ...Object.keys(snapshot.pending)])) if (!await allowedBy(privacy, name)) excluded.push(name);
		if (excluded.length) { const ids = await retire(snapshot, excluded, guard); if (ids.length) await r.retire(ids); await r.exclude(excluded); }
		const {files: prior, excluded: omission} = r.snapshot(), here = await physical(privacy, guard, prior, saved?.removedMedia);
		const inclusions = Object.keys(here.files).filter(name => omission[name]);
		if (inclusions.length && typeof r.saveBatch !== 'function') for (const name of inclusions) await r.include(name);
		const gone = Object.keys(prior).filter(name => name !== CARDS && name !== SETTINGS && !settingsAsset(name) && !Object.hasOwn(here.files, name));
		const added = Object.keys(here.files).filter(name => !Object.hasOwn(prior, name));
		const uncheckpointedPulls = new Set(), editedNotes = new Set(), batchSaves = [];
		deferCards = true;
		try {
			for (const from of [...gone]) {
				if (!isNoteFile(from)) continue;
				let to = added.find(name => isNoteFile(name) && fold(name) === fold(from));
				if (!to || !await recordedCaseRename(from, to, prior[from], here.snapshot.index.notes[to])) {
					const matches = added.filter(name => isNoteFile(name) && here.files[name].hash === prior[from]);
					if (matches.length !== 1 || gone.filter(name => prior[name] === prior[from]).length !== 1) continue;
					to = matches[0];
				}
				if (inclusions.includes(to)) { await r.include(to); inclusions.splice(inclusions.indexOf(to), 1); }
				await r.rename(from, to);
				prior[to] = prior[from]; delete prior[from];
				gone.splice(gone.indexOf(from), 1); added.splice(added.indexOf(to), 1);
			}
			if (typeof r.recoverPulled === 'function' && saved?.connectionId) {
				const knownBase = r.snapshot().base;
				for (const [file, entry] of Object.entries(here.snapshot.index.notes)) {
					const pf = entry?.pulledFrom;
					if (!entry?.trashed || pf?.connectionId !== saved.connectionId || !pf.file || prior[pf.file] || knownBase[pf.file] || !await allowedBy(privacy, pf.file)) continue;
					if (Object.hasOwn(here.files, pf.file) || Object.values(here.snapshot.index.notes).some(other => !other.trashed && other.pulledFrom?.connectionId === saved.connectionId && other.pulledFrom?.file === pf.file)) continue;
					await r.recoverPulled(pf.file, pf.hash, pf, {remove: true});
					const actual = (await folder.read()).index, kept = actual.notes[file];
					if (kept?.trashed && kept.pulledFrom && /^sha256:[0-9a-f]{64}$/.test(kept.revision || '')) {
						const cleared = markTrashed(actual, file, {digest: kept.revision.slice(7), now: kept.trashedAt ?? now()});
						delete cleared.notes[file].pulledFrom;
						await folder.metadata(actual, cleared, {guard});
					}
					delete prior[pf.file];
					const gIdx = gone.indexOf(pf.file);
					if (gIdx >= 0) gone.splice(gIdx, 1);
				}
			}
			for (const [name, row] of Object.entries(here.files)) if (prior[name] !== row.hash) {
				if (!prior[name] && media(name) && saved?.pulledMedia && typeof r.recoverPulled === 'function') {
					const pm = saved.pulledMedia[await sha256(name)];
					if (pm?.hash === row.hash) {
						await r.recoverPulled(name, pm.hash, pm);
						prior[name] = pm.hash;
						continue;
					}
				}
				const entry = here.snapshot.index.notes[name];
				if (!prior[name] && isNoteFile(name) && entry?.pulledFrom?.connectionId === saved?.connectionId && entry?.canonicalHistory && typeof r.recoverPulled === 'function') {
					const raw = await folder.store.read('history/' + manifestName(entry.id));
					if (raw) {
						const {ledger, manifest} = parseCanonical(raw, {noteId: entry.id, now: now()});
						const pf = entry.pulledFrom, origin = pf.file || name;
						if (ledger.sha256 === entry.canonicalHistory && ledger.records[0]?.transaction?.operation === 'notes.sync.pull' && manifest.versions[0]?.hash) {
							const pulledHash = manifest.versions[0].hash;
							let recovered = origin === name;
							if (origin !== name && !Object.hasOwn(here.files, origin)) {
								await r.recoverPulled(origin, pulledHash, pf.hash === pulledHash ? pf : null, {to: name});
								const after = r.snapshot();
								if (after.files[name] === pulledHash && after.moves.some(move => move.from === origin && move.to === name)) {
									const gIdx = gone.indexOf(origin);
									if (gIdx >= 0) gone.splice(gIdx, 1);
									recovered = true;
								}
							} else if (recovered) await r.recoverPulled(origin, pulledHash, pf.hash === pulledHash ? pf : null);
							if (recovered) {
								prior[name] = pulledHash;
								if (origin === name && ledger.records.length === 1 && pulledHash === row.hash) {
									uncheckpointedPulls.add(name);
									pendingArrivals.set(name, entry);
									continue;
								}
								if (pulledHash === row.hash) continue;
							}
						}
					}
				}
				const bytes = row.bytes || await folder.store.read(name);
				if (!(bytes instanceof Uint8Array)) throw fail('changed', name);
				if (isNoteFile(name)) editedNotes.add(name);
				if (typeof r.saveBatch === 'function' && !media(name)) batchSaves.push([name, bytes]);
				else await r.save(name, bytes);
			}
			if (typeof r.saveBatch !== 'function') for (const name of gone) await r.remove(name);
			if (includeCards) {
			if (omission[CARDS]) {
				if (typeof r.saveBatch === 'function') inclusions.push(CARDS);
				else await r.include(CARDS);
			}
			const cardsSnap = r.snapshot(), cards = cardsSnap.files[CARDS], awaitingFirstCards = !settling && !cardsSnap.base?.[CARDS];
			const hasPulledHere = awaitingFirstCards && Object.values(here.snapshot.index.notes).some(e => !e?.trashed && e?.pulledFrom?.connectionId === saved?.connectionId);
			if (cards || typeof given.enqueueBatch !== 'function' || Object.keys(here.files).some(isNoteFile) || here.snapshot.index.sections?.length || hasNonDefaultCollapsed(here.snapshot.index.collapsed)) {
				const old = cards && await folder.store.read('history/blobs/' + cards);
				const bytes = await cardBytes(here.snapshot, old, privacy, uncheckpointedPulls, editedNotes, {awaitingFirstCards, connectionId: saved?.connectionId});
				const skipEmptyMidPull = hasPulledHere && !old && cachedCardsParsed && !Object.keys(cachedCardsParsed.notes).length && !cachedCardsParsed.sections?.list?.length && !cachedCardsParsed.collapsed;
				if (!skipEmptyMidPull && !same(old, bytes)) {
					if (typeof r.saveBatch === 'function') batchSaves.push([CARDS, bytes]);
					else await r.save(CARDS, bytes);
				}
			}
		}
		observingSettings = true;
		try {
			if (includeSettings) {
				if (omission[SETTINGS]) {
					if (typeof r.saveBatch === 'function') inclusions.push(SETTINGS);
					else await r.include(SETTINGS);
				}
				const snap = r.snapshot(), snapFiles = snap.files;
				const currentId = snapFiles[SETTINGS];
				const shelf = await personal.snapshot();
				if (currentId || Object.keys(shelf.records || {}).length > 0) {
					const oldBytes = currentId && await folder.store.read('history/blobs/' + currentId);
					let extra = {};
					if (oldBytes) {
						try { extra = (await decodePersonalSettings(oldBytes, {allowExternal: true})).extra || {}; } catch {}
					}
					const {bytes, assets} = await encodePersonalSettingsWithAssets({records: shelf.records, blobs: shelf.blobs, extra}, {inlineCap: settingsInlineCap});
					const neededAssets = new Set();
					for (const [sha, assetBytes] of Object.entries(assets)) {
						const assetName = SETTINGS_AREA + '/' + sha;
						neededAssets.add(assetName);
						if (omission[assetName]) {
							if (typeof r.saveBatch === 'function') inclusions.push(assetName);
							else await r.include(assetName);
						}
						if (snapFiles[assetName] !== sha) {
							if (typeof r.saveBatch === 'function') batchSaves.push([assetName, assetBytes]);
							else await r.save(assetName, assetBytes);
						}
					}
					if (!snap.holds?.[SETTINGS]) {
						for (const name of Object.keys(snapFiles)) {
							if (settingsAsset(name) && !neededAssets.has(name)) {
								if (typeof r.saveBatch === 'function') gone.push(name);
								else await r.remove(name);
							}
						}
					}
					if (!same(oldBytes, bytes)) {
						if (typeof r.saveBatch === 'function') batchSaves.push([SETTINGS, bytes]);
						else await r.save(SETTINGS, bytes);
					}
				}
			}
				if (typeof r.saveBatch === 'function') await r.saveBatch(batchSaves, gone, inclusions);
			} finally { observingSettings = false; }
		} finally { deferCards = false; }
	}
	async function openCoreSlot(initialCtx) {
		let activeCtx = initialCtx;
		let head, tainted = false;
		const arrivals = new Map(), deferredMedia = new Map();
		const guard = () => activeCtx.guard();
		const privacy = {allows: name => activeCtx.privacy.allows(name)};
		const remote = new Proxy({}, {
			get(_target, key) { const r = activeCtx.remote; return r ? r[key] : undefined; },
			has(_target, key) { const r = activeCtx.remote; return r ? key in r : false; },
		});
		const read = async () => {
			await guard();
			const held = (await readSyncStateFrozen(folder.store)).plain;
			if (!sameConnection(held, activeCtx.saved)) throw fail('connection');
			return held.replica || null;
		};
		const blobPath = key => {
			const match = /^\.rapier-sync-core\/bytes\/([0-9a-f]{64})$/.exec(key);
			if (!match) throw fail('journal');
			return 'history/blobs/' + match[1];
		};
		const bytesOf = id => folder.store.read('history/blobs/' + id);
		async function writeCoreBlobs(entries) {
			const unique = new Map();
			for (const [key, bytes] of entries) {
				const file = blobPath(key);
				const prev = unique.get(file);
				if (prev && !same(prev, bytes)) throw fail('storage', file);
				unique.set(file, bytes.slice());
			}
			if (!unique.size) return;
			await guard();
			await folder.owner.transact(folder.scope, async ({index}) => {
				const writes = [];
				for (const [file, bytes] of unique) {
					const old = await folder.store.read(file);
					if (old && !same(old, bytes)) throw fail('storage', file);
					if (!old) writes.push({file, bytes, createOnly: true});
				}
				return {kind: 'sync-core-bytes', index, writes};
			}, {brief: true, admissionGuard: guard});
		}
		let coalescedBlobs = null;
		function enqueueBlobPut(key, bytes) {
			blobPath(key);
			return new Promise((resolve, reject) => {
				if (!coalescedBlobs) {
					const batch = coalescedBlobs = [];
					Promise.resolve().then(async () => {
						coalescedBlobs = null;
						try {
							await writeCoreBlobs(batch.map(item => [item.key, item.bytes]));
							for (const item of batch) item.resolve();
						} catch (error) {
							tainted = true;
							for (const item of batch) item.reject(error);
						}
					});
				}
				coalescedBlobs.push({key, bytes, resolve, reject});
			});
		}
		async function cardsApply(before, next, baseline) {
			if (!next.files[CARDS]) return;
			let desired;
			try { desired = JSON.parse(td.decode(await bytesOf(next.files[CARDS]))); } catch { return; }
			if (!desired || Array.isArray(desired) || typeof desired !== 'object' || desired.version !== 1 || !desired.notes || !Array.isArray(desired.sections?.list)) return;
			let old = {notes: {}, sections: {list: []}};
			if (before.files[CARDS]) {
				try {
					const parsed = JSON.parse(td.decode(await bytesOf(before.files[CARDS])));
					if (parsed?.version === 1 && parsed.notes && Array.isArray(parsed.sections?.list)) old = parsed;
				} catch {}
			}
			const actual = (await folder.read()).index, wanted = structuredClone(actual), hasCardsBase = Boolean(before.files[CARDS]);
			for (const [name, row] of Object.entries(desired.notes)) {
				if (!wanted.notes[name] || wanted.notes[name].trashed || !await allowedBy(privacy, name)) continue;
				const entry = actual.notes[name], arrived = arrivals.get(name) || pendingArrivals.get(name);
				const pfOrder = entry?.pulledFrom?.connectionId === activeCtx.saved?.connectionId && typeof entry.pulledFrom.order === 'string' ? entry.pulledFrom.order : null;
				const base = baseline.get(name) || (!old.notes[name]
					? (arrived?.id === entry.id ? fields(arrived) : pfOrder !== null ? fields({order: pfOrder}) : fields(undefined))
					: (!old.notes[name].order && pfOrder !== null ? {...fields(old.notes[name]), order: pfOrder} : fields(old.notes[name])));
				const cur = fields(actual.notes[name]), des = fields(row);
				for (const field of FIELDS) if (Object.hasOwn(row, field)) {
					if (field === 'order' && !row.order) continue;
					if (cur[field] !== base[field] && cur[field] !== des[field]) throw fail('changed', CARDS);
					wanted.notes[name][field] = row[field];
				}
				const curSkill = cur.skill === true, baseSkill = base.skill === true, wantSkill = des.skill === true;
				if (curSkill !== baseSkill && curSkill !== wantSkill) throw fail('changed', CARDS);
				wanted.notes[name].skill = wantSkill;
				const curKind = cur.kind || '', baseKind = base.kind || '', wantKind = des.kind || '';
				if (curKind !== baseKind && curKind !== wantKind) throw fail('changed', CARDS);
				if (wantKind) wanted.notes[name].kind = wantKind;
				else delete wanted.notes[name].kind;
				const curAgent = cleanAgent(cur.agent), baseAgent = cleanAgent(base.agent), wantAgent = cleanAgent(des.agent);
				if (!sameAgent(curAgent, baseAgent) && !sameAgent(curAgent, wantAgent)) throw fail('changed', CARDS);
				if (wantAgent) wanted.notes[name].agent = wantAgent;
				else delete wanted.notes[name].agent;
				const curRem = boundReminder(actual.notes[name]), baseRem = boundReminder(base), wantRem = boundReminder(des);
				if (!equal(curRem, baseRem) && !equal(curRem, wantRem)) throw fail('changed', CARDS);
				if (!equal(curRem, wantRem)) {
					if (wantRem) {
						if (JSON.stringify(curRem?.remind) !== JSON.stringify(wantRem.remind)) delete wanted.notes[name].remindAction;
						wanted.notes[name].remind = wantRem.remind;
						if (wantRem.remindDone) wanted.notes[name].remindDone = wantRem.remindDone; else delete wanted.notes[name].remindDone;
						if (wantRem.remindDoneFor) wanted.notes[name].remindDoneFor = wantRem.remindDoneFor; else delete wanted.notes[name].remindDoneFor;
						if (wantRem.remindSnoozedUntil) wanted.notes[name].remindSnoozedUntil = wantRem.remindSnoozedUntil; else delete wanted.notes[name].remindSnoozedUntil;
					} else {
						delete wanted.notes[name].remind;
						delete wanted.notes[name].remindDone;
						delete wanted.notes[name].remindDoneFor;
						delete wanted.notes[name].remindSnoozedUntil;
						delete wanted.notes[name].remindAction;
					}
				}
			}
			const current = actual.sections.map(row => row.name);
			if (!equal(current, old.sections.list) && !equal(current, desired.sections.list)) throw fail('changed', CARDS);
			const sections = new Map(actual.sections.map(row => [row.name, row]));
			wanted.sections = desired.sections.list.map(name => {
				const existing = sections.get(name);
				const wantCol = hasCardsBase || Object.hasOwn(desired.sections, 'collapsed') ? desired.sections.collapsed?.[name] === true : existing?.collapsed === true;
				if (existing && hasCardsBase) {
					const curCol = existing.collapsed === true, baseCol = old.sections.collapsed?.[name] === true;
					if (curCol !== baseCol && curCol !== wantCol) throw fail('changed', CARDS);
				}
				return existing ? {...existing, name, collapsed: wantCol} : {name, collapsed: wantCol};
			});
			if (desired.collapsed || old.collapsed) {
				wanted.collapsed = {...actual.collapsed};
				for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
					const curCol = actual.collapsed?.[k] ?? def;
					const baseCol = hasCardsBase ? (old.collapsed?.[k] ?? def) : curCol;
					const wantCol = desired.collapsed ? (desired.collapsed[k] ?? def) : (hasCardsBase ? def : curCol);
					if (curCol !== baseCol && curCol !== wantCol) throw fail('changed', CARDS);
					wanted.collapsed[k] = wantCol;
				}
			}
			if (!equal(actual, wanted)) await folder.metadata(actual, wanted, {guard});
			for (const name of Object.keys(desired.notes)) { arrivals.delete(name); pendingArrivals.delete(name); }
		}
		async function readSettingsDoc(snapshot) {
			if (!snapshot.files[SETTINGS]) return null;
			const manifestBytes = await bytesOf(snapshot.files[SETTINGS]);
			if (!manifestBytes) return null;
			const probe = await decodePersonalSettings(manifestBytes, {allowExternal: true});
			if (!probe.external?.length) return probe;
			const externalBlobs = new Map();
			for (const sha of probe.external) {
				const id = snapshot.files[SETTINGS_AREA + '/' + sha];
				if (!id) throw fail('unreadable', SETTINGS);
				const assetBytes = await bytesOf(id);
				if (!assetBytes) throw fail('unreadable', SETTINGS);
				externalBlobs.set(sha, assetBytes);
			}
			return decodePersonalSettings(manifestBytes, {externalBlobs});
		}
		async function settingsApply(before, next) {
			if (!includeSettings || !next.files[SETTINGS]) return;
			let desired;
			try { desired = await readSettingsDoc(next); }
			catch { return; }
			if (!desired) return;
			let base = null;
			if (before.files[SETTINGS]) {
				try { base = await readSettingsDoc(before); }
				catch {}
			}
			await personal.commit({records: desired.records, blobs: desired.blobs}, base);
		}
		async function project(before, next) {
			const saved = activeCtx.saved;
			const baseline = new Map(), handled = new Set();
			const gone = Object.keys(before.files).filter(name => isNoteFile(name) && !Object.hasOwn(next.files, name));
			const added = Object.keys(next.files).filter(name => isNoteFile(name) && !Object.hasOwn(before.files, name));
			for (const from of gone) {
				if (!await allowedBy(privacy, from)) continue;
				const matches = added.filter(to => next.files[to] === before.files[from]);
				if (matches.length !== 1 || gone.filter(name => before.files[name] === before.files[from]).length !== 1) continue;
				const to = matches[0]; if (!await allowedBy(privacy, to)) continue;
				const state = await folder.read(), source = state.index.notes[from], target = state.index.notes[to];
				if (source && !source.trashed) {
					if (target && !target.trashed) throw fail('taken', to);
					if (await sha256(await folder.store.read(from)) !== before.files[from]) throw fail('changed', from);
					const receipt = await folder.rename({file: from, id: source.id, expectedDigest: before.files[from], wanted: to}, {guard});
					if (receipt.file !== to) throw fail('taken', to);
					baseline.set(to, fields(receipt.index.notes[to]));
				} else if (!target || target.trashed || await sha256(await folder.store.read(to)) !== next.files[to] && !await recordedCaseRename(from, to, before.files[from], target)) throw fail('changed', from);
				handled.add(from); handled.add(to);
			}
			const changed = Object.keys(next.files).filter(name => name !== CARDS && name !== SETTINGS && !settingsAsset(name) && !handled.has(name) && (next.files[name] !== before.files[name] || !equal(next.merges?.[name], before.merges?.[name])));
			const mediaChanged = [], noteChanged = [];
			for (const name of changed) {
				if (media(name)) mediaChanged.push(name);
				else noteChanged.push(name);
			}
			const mediaCreates = [], pulledMediaMeta = {};
			let hasPulledMediaMeta = false;
			for (const name of mediaChanged) {
				if (!await allowedBy(privacy, name)) continue;
				await guard();
				const bytes = await bytesOf(next.files[name]), actual = await folder.store.read(name);
				if (!bytes) throw fail('storage', name);
				if (actual && !same(actual, bytes)) throw fail('taken', name);
				if (!actual) {
					const mb = next.base?.[name];
					if (mb?.hash === next.files[name]) {
						pulledMediaMeta[await sha256(name)] = {hash: mb.hash, rev: mb.rev, size: mb.size, ...(mb.id ? {id: mb.id} : {})};
						hasPulledMediaMeta = true;
					}
					mediaCreates.push([name, bytes]);
				}
			}
			if (hasPulledMediaMeta) {
				await updateSyncState(folder, state => {
					if (!sameConnection(state.plain, saved)) throw fail('connection');
					return {...state, plain: {...state.plain, pulledMedia: {...state.plain.pulledMedia, ...pulledMediaMeta}}};
				}, {guard});
			}
			for (const [name, bytes] of mediaCreates) {
				const [area, file] = name.split('/');
				if (area === 'audio') await folder.createAudio('Recording.md', '', bytes, file, {exact: true, guard});
				else await folder.createAttachment(file, bytes, {exact: true, guard});
			}
			for (const name of gone) {
				if (handled.has(name) || !await allowedBy(privacy, name)) continue;
				const actual = (await folder.read()).index, entry = actual.notes[name];
				if (!entry || entry.trashed) continue;
				if (await sha256(await folder.store.read(name)) !== before.files[name]) throw fail('changed', name);
				const admit = async () => { await guard(); if (await sha256(await folder.store.read(name)) !== before.files[name]) throw fail('changed', name); };
				const trashed = markTrashed(actual, name, {digest: before.files[name], now: now()});
				delete trashed.notes[name].pulledFrom;
				await folder.metadata(actual, trashed, {guard: admit});
			}
			let currentIndex = noteChanged.length ? (await folder.read()).index : null;
			const batchCreates = [], batchCreateFolded = new Set();
			const flushBatchCreates = async () => {
				if (!batchCreates.length) return;
				const items = batchCreates.splice(0);
				batchCreateFolded.clear();
				if (items.length === 1 || typeof folder.createPulledBatch !== 'function') {
					for (const item of items) {
						if (Object.keys(currentIndex.notes).some(k => k !== item.name && fold(k) === fold(item.name) && !currentIndex.notes[k]?.trashed)) throw fail('case', item.name);
						const receipt = await folder.create(item.text, item.name, item.extra, undefined, {guard, canonical: {operation: 'notes.sync.pull'}});
						if (receipt.file !== item.name) throw fail('taken', item.name);
						currentIndex = receipt.index;
						const entry = currentIndex.notes[item.name];
						baseline.set(item.name, fields(entry)); arrivals.set(item.name, entry);
					}
				} else {
					const receipt = await folder.createPulledBatch(items, {guard});
					currentIndex = receipt.index;
					for (const item of items) {
						const entry = currentIndex.notes[item.name];
						if (!entry) throw fail('taken', item.name);
						baseline.set(item.name, fields(entry)); arrivals.set(item.name, entry);
					}
				}
			};
			for (const name of noteChanged) {
				if (!await allowedBy(privacy, name)) continue;
				await guard();
				const bytes = await bytesOf(next.files[name]);
				let actual = await folder.store.read(name);
				if (!bytes) throw fail('storage', name);
				let entry = currentIndex.notes[name];
				const folded = fold(name);
				const ciTrashed = !actual && !entry
					? Object.keys(currentIndex.notes).find(k => k !== name && fold(k) === folded && currentIndex.notes[k]?.trashed === true)
					: undefined;
				const expected = before.files[name] ?? (entry?.trashed ? before.base?.[name]?.hash : undefined);
				const proof = next.merges?.[name];
				if (!actual && !entry && !ciTrashed && !expected && !proof && !batchCreateFolded.has(folded)) {
					const pulledBase = next.base?.[name];
					const pulledFrom = pulledBase ? {connectionId: saved.connectionId, file: name, hash: pulledBase.hash, rev: pulledBase.rev, size: pulledBase.size, ...(pulledBase.id ? {id: pulledBase.id} : {})} : undefined;
					batchCreates.push({name, text: td.decode(bytes), extra: pulledFrom ? {pulledFrom} : {}});
					batchCreateFolded.add(folded);
					continue;
				}
				await flushBatchCreates();
				entry = currentIndex.notes[name];
				if (!actual && !entry && ciTrashed) {
					const ciBytes = await folder.store.read(ciTrashed);
					if (ciBytes) {
						const renamed = await folder.rename({file: ciTrashed, id: currentIndex.notes[ciTrashed].id, expectedDigest: await sha256(ciBytes), wanted: name, linking: []}, {guard});
						if (renamed.file === name) {
							currentIndex = renamed.index;
							entry = currentIndex.notes[name];
							actual = await folder.store.read(name);
						}
					}
				}
				if (actual && entry?.trashed && !before.files[name] && !before.base?.[name]) {
					await folder.readCanonical({file: name, id: entry.id});
					const receipt = await folder.receiveOverTrash({file: name, id: entry.id, expectedDigest: await sha256(actual), text: td.decode(bytes)}, {guard});
					currentIndex = receipt.index;
					entry = receipt.index.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry);
					continue;
				}
				const wasTrashed = Boolean(entry?.trashed);
				const exp = before.files[name] ?? (wasTrashed ? before.base?.[name]?.hash : undefined);
				if (!same(actual, bytes) || wasTrashed) {
					if (actual && (!exp || await sha256(actual) !== exp)) throw fail('changed', name);
					if (!actual) {
						if (exp) throw fail('changed', name);
						const pulledBase = next.base?.[name];
						const pulledFrom = pulledBase ? {connectionId: saved.connectionId, file: name, hash: pulledBase.hash, rev: pulledBase.rev, size: pulledBase.size, ...(pulledBase.id ? {id: pulledBase.id} : {})} : undefined;
						const receipt = await folder.create(td.decode(bytes), name, pulledFrom ? {pulledFrom} : {}, undefined, {guard, canonical: {operation: 'notes.sync.pull'}});
						if (receipt.file !== name) throw fail('taken', name);
						currentIndex = receipt.index;
						entry = receipt.index.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry);
					} else {
						await folder.readCanonical({file: name, id: entry.id});
						if (proof?.hash === next.files[name]) await writePlainNote({folder, file: name, id: entry.id, digest: exp, text: td.decode(bytes), conflicts: proof.conflicts, guard, now});
						else await folder.save({file: name, id: entry.id, expectedDigest: exp, text: td.decode(bytes)}, {admissionGuard: guard, canonical: {operation: 'notes.sync.pull'}});
						currentIndex = (await folder.read()).index;
						if (wasTrashed) { entry = currentIndex.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry); }
					}
				}
				if (proof?.hash === next.files[name] && !equal(proof, before.merges?.[name]) && same(actual, bytes)) {
					await folder.readCanonical({file: name, id: entry.id});
					await writePlainNote({folder, file: name, id: entry.id, digest: next.files[name], text: td.decode(bytes), conflicts: proof.conflicts, guard, now});
					currentIndex = (await folder.read()).index;
				}
			}
			await flushBatchCreates();
			for (const name of Object.keys(before.files).filter(name => media(name) && !Object.hasOwn(next.files, name) && !next.excluded?.[name])) {
				deferredMedia.set(name, before.files[name]);
			}
			const heldRemoved = (await readSyncStateFrozen(folder.store)).plain?.removedMedia;
			if (heldRemoved && Object.keys(heldRemoved).length) {
				for (const [area, names] of [['attachments', await folder.store.list('attachments')], ['audio', await folder.store.list('audio')]]) for (const leaf of names) {
					const path = area + '/' + leaf, expected = heldRemoved[await sha256(path)];
					if (expected && !deferredMedia.has(path)) deferredMedia.set(path, expected);
				}
			}
			for (const [name, expected] of [...deferredMedia]) {
				if (Object.hasOwn(next.files, name) || next.excluded?.[name]) { deferredMedia.delete(name); continue; }
				if (!await allowedBy(privacy, name)) continue;
				if (await folder.removeSyncedMedia(name, expected, {guard})) deferredMedia.delete(name);
			}
			if (!deferCards && (next.files[CARDS] !== before.files[CARDS] || gone.length || added.length)) await cardsApply(before, next, baseline);
			if (!observingSettings && next.files[SETTINGS] !== before.files[SETTINGS]) await settingsApply(before, next);
			observedGeneration = folder.owner?.contentGeneration ?? 0;
		}
		const disk = {
			async keys() {
				const kept = await read(); head = kept?.key ?? null;
				const blobs = (await folder.store.list('history/blobs')).filter(name => /^[0-9a-f]{64}$/.test(name)).map(name => ROOT + 'bytes/' + name);
				await guard(); return kept ? [kept.key, ...blobs] : blobs;
			},
			async get(key) {
				try {
					await guard();
					if (key.startsWith(ROOT + 'bytes/')) return folder.store.read(blobPath(key));
					const kept = await read(); if (kept?.key !== key) throw fail('changed'); return te.encode(kept.text);
				} catch (error) { tainted = true; throw error; }
			},
			async putMany(entries) {
				try { await writeCoreBlobs(entries); }
				catch (error) { tainted = true; throw error; }
			},
			async put(key, bytes) {
				try {
					await guard();
					if (key.startsWith(ROOT + 'bytes/')) return enqueueBlobPut(key, bytes);
					if (!/^\.rapier-sync-core\/journal\/[0-9]{16}-[0-9a-f]{64}$/.test(key)) throw fail('journal');
					const kept = await read(); if ((kept?.key ?? null) !== head) throw fail('changed');
					const saved = activeCtx.saved;
					const next = readReplicaJournal(bytes), before = kept ? readReplicaJournal(te.encode(kept.text)) : {files: {}, merges: {}};
					const makeCheckpoint = removed => state => {
						if (!sameConnection(state.plain, saved) || (state.plain.replica?.key ?? null) !== head) throw fail('connection');
						const {pulledMedia: _pm, removedMedia: _rm, ...cleanPlain} = state.plain;
						return {...state, plain: {...cleanPlain, ...(removed ? {removedMedia: removed} : {}), replica: {key, text: td.decode(bytes)}, syncedAt: next.syncedAt}};
					};
					const relocated = Object.entries(next.copies).flatMap(([origin, target]) => {
						const path = origin.slice(0, -65), expected = origin.slice(-64);
						return media(path) && before.files[path] === expected && next.files[path] !== expected && next.files[target] === expected &&
							!before.base?.[path] && next.base?.[path]?.hash === next.files[path] ? [{path, target, expected}] : [];
					});
					if (relocated.length) {
						if (relocated.length !== 1) throw fail('journal');
						const notes = await Promise.all(Object.entries(next.files).filter(([name, id]) => /\.md$/i.test(name) && id !== before.files[name])
							.map(async ([file, id]) => ({file, expectedDigest: before.files[file], text: td.decode(await bytesOf(id))})));
						for (const row of notes) await folder.readCanonical({file: row.file});
						await folder.relocateSyncMedia({...relocated[0], content: next.files[relocated[0].path], bytes: await bytesOf(next.files[relocated[0].path]), notes}, {guard, checkpoint: makeCheckpoint(null)});
					} else {
						await project(before, next); await guard();
						const remaining = deferredMedia.size ? Object.fromEntries(await Promise.all([...deferredMedia].map(async ([name, hash]) => [await sha256(name), hash]))) : null;
						await updateSyncState(folder, makeCheckpoint(remaining), {guard});
					}
					head = key;
				} catch (error) { tainted = true; throw error; }
			},
			async delete(key) {
				if (key.startsWith(ROOT + 'journal/') && key !== head) return false;
				tainted = true;
				throw fail('storage');
			},
		};
		const canRestore = async (name, hash) => {
			await guard();
			if (!isNoteFile(name) || !await allowedBy(privacy, name)) return false;
			const {index} = await folder.read(), notes = index.notes;
			const target = notes[name] ? name : Object.keys(notes).find(k => fold(k) === fold(name) && notes[k]?.trashed === true);
			const entry = target ? notes[target] : null;
			if (entry) {
				if (!entry.trashed) return false;
				const kept = await folder.readCanonical({file: target, id: entry.id});
				await guard();
				return kept.file === target && kept.index.notes[target]?.trashed === true && kept.digest === hash;
			}
			const expired = Object.values(index.tombstones || {}).flat().some(row =>
				row && !row.pending && !row.revivedAt && Number.isSafeInteger(row.deletedAt) && row.file === name && row.digest === hash);
			if (!expired || await folder.store.read(name) !== null) return false;
			await guard();
			return !(await folder.read()).index.notes[name] && await folder.store.read(name) === null;
		};
		const canRepublish = async (name, agreed, hash) => {
			await guard();
			if (!isNoteFile(name) || !await allowedBy(privacy, name)) return false;
			const entry = (await folder.read()).index.notes[name];
			if (!entry || entry.trashed) return false;
			const kept = await folder.readCanonical({file: name, id: entry.id});
			await guard();
			return kept.file === name && kept.index.notes[name]?.trashed !== true && kept.digest === hash;
		};
		const r = await replica({disk, store: remote, now, guard, allows: name => privacy.allows(name), beforeSettled: () => observe(r, privacy, guard, {settling: true}), canRestore, canRepublish, device: record.device, settingsInlineCap});
		return {
			core: r,
			get saved() { return activeCtx.saved; },
			get lockedSerial() { return activeCtx.lockedSerial; },
			get head() { return head; },
			get tainted() { return tainted; },
			rebind(nextCtx) {
				activeCtx = nextCtx;
				arrivals.clear();
				deferredMedia.clear();
			},
		};
	}
	async function ensureCore(ctx) {
		const currentKey = (await readSyncStateFrozen(folder.store)).plain?.replica?.key ?? null;
		if (coreSlot && !coreSlot.tainted && sameConnection(coreSlot.saved, ctx.saved) &&
				coreSlot.lockedSerial === ctx.lockedSerial && coreSlot.head === currentKey &&
				!coreSlot.core.status().attention.some(row => row.name === '')) {
			coreSlot.rebind(ctx);
			core = coreSlot.core;
			return core;
		}
		coreSlot = await openCoreSlot(ctx);
		core = coreSlot.core;
		return core;
	}
	async function receive(r, remote) {
		if (typeof remote.batchRefusals === 'function') for (const proof of await remote.batchRefusals()) await r.settleBatchRefusal(proof);
		if (typeof remote.batchReceipts === 'function') for (const envelope of await remote.batchReceipts()) await r.settleBatch(envelope);
		if (typeof remote.receipts === 'function') for (const receipt of await remote.receipts()) await r.settle(receipt);
	}
	async function handoff(r, ctx) {
		if (typeof given.enqueueBatch !== 'function') return;
		await ctx.guard();
		await receive(r, ctx.remote);
		if (typeof given.acknowledgeOutbox === 'function') await r.acknowledge();
		let batch;
		try { batch = await r.batch(); } catch (error) {
			const previous = r.snapshot().batch;
			if (error.code !== 'batch_pending' || !previous || typeof ctx.remote.retireUnsentBatch !== 'function') throw error;
			await ctx.guard();
			if (previous.place !== given.place) throw fail('destination');
			if (await ctx.remote.retireUnsentBatch({id: previous.id, operations: previous.operations.map(({operation: row}) => ({id: row.id, sha256: row.hash}))}) !== true) throw error;
			await ctx.guard();
			await receive(r, ctx.remote);
			await r.acknowledge(); batch = await r.batch();
		}
		if (!batch) return {queued: false, state: r.status().state};
		if (batch.place !== given.place) throw fail('destination');
		await ctx.guard();
		await ctx.remote.enqueueBatch({id: batch.id, ...(batch.expectedHead === undefined ? {} : {place: batch.place, expectedHead: batch.expectedHead}), operations: batch.operations.map(row => row.operation)}, batch.operations.map(row => row.bytes));
		await ctx.guard();
		return {queued: true, batchId: batch.id, count: batch.operations.length};
	}
	function handoffLocal() {
		const ticket = epoch;
		if (queuedHandoff && queuedHandoff.ticket === ticket && !queuedHandoff.started) {
			return queuedHandoff.promise;
		}
		const entry = {ticket, started: false, promise: null};
		const work = async () => {
			for (;;) {
				await active(ticket);
				if (running) { await running.catch(() => {}); continue; }
				return once(async () => {
					entry.started = true;
					if (queuedHandoff === entry) queuedHandoff = null;
					await active(ticket);
					const ctx = await context(ticket); core = await ensureCore(ctx);
					try {
						await observe(core, ctx.privacy, ctx.guard);
						return await handoff(core, ctx);
					} catch (error) {
						coreSlot = null;
						throw error;
					}
				});
			}
		};
		const task = handoffs.then(work, work);
		entry.promise = task;
		queuedHandoff = entry;
		handoffs = task.catch(() => {});
		return task;
	}
	const result = r => {
		const status = r.status(), held = status.attention.map(({name, reason}) => ({name, why: reason}));
		if (status.state === 'waiting' && !held.length) held.push({name: '', why: 'waiting'});
		return {...status, held: held.filter(row => !media(row.name)), media: {held: held.filter(row => media(row.name))}, cards: {held: []},
			conflicts: held.filter(row => row.why === 'conflict' && /\.md$/i.test(row.name)).length};
	};
	return Object.freeze({
		record,
		handoffLocal,
		status: () => {
			const st = core?.status() || {state: 'saved', attention: []};
			if (st.state === 'synced' && (folder.owner?.contentGeneration ?? 0) !== observedGeneration) return {...st, state: 'waiting'};
			return st;
		},
		async pending() {
			const frozen = await readSyncStateFrozen(folder.store);
			const saved = frozen.plain;
			if (!saved || !samePlace(saved, record)) return {notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0};
			let journal = {files: {}, base: {}, excluded: {}};
			if (saved.replica?.text) {
				try { journal = readReplicaJournal(te.encode(saved.replica.text)); } catch {}
			}
			const locked = await lockedSyncBoundary(folder, () => {});
			const noLocked = (frozen.lockedFiles || []).length === 0 && !folder.store.deviceOnly;
			const allows = async name => {
				if ((!includeMedia && media(name)) || (!includeCards && name === CARDS) || (!includeSettings && name === SETTINGS)) return false;
				if (name === SETTINGS) return true;
				if (noLocked) return true;
				const check = locked.allows(name);
				return typeof check === 'boolean' ? check : await check;
			};
			const snapshot = await folder.read(), live = new Map();
			for (const [name, entry] of Object.entries(snapshot.index.notes)) {
				if (entry.trashed || plainIgnoredName(name) || !await allows(name)) continue;
				const rev = /^sha256:([0-9a-f]{64})$/.exec(entry.revision || '')?.[1] || '';
				live.set(name, {hash: rev, area: 'notes'});
			}
			if (includeMedia) {
				const revivals = new Set(snapshot.index.assetRevivals || []), tombstoned = new Set();
				for (const [id, row] of Object.entries(snapshot.index.assetTombstones || {})) {
					if (row?.file && row.content && !revivals.has(id)) tombstoned.add(row.file.normalize('NFC').toLowerCase() + ':' + row.content);
				}
				for (const [area, names] of [['attachments', await folder.store.list('attachments')], ['audio', await folder.store.list('audio')]]) {
					for (const leaf of names) {
						if (plainIgnoredName(leaf) || !(area === 'audio' ? validRecordingName(leaf) : isAttachmentName(leaf))) continue;
						const path = area + '/' + leaf;
						if (!await allows(path)) continue;
						const knownHash = journal.files?.[path];
						if (knownHash && !tombstoned.has(path.normalize('NFC').toLowerCase() + ':' + knownHash)) {
							live.set(path, {hash: knownHash, area});
						} else {
							live.set(path, {hash: '', area});
						}
					}
				}
			}
			let notes = 0, pictures = 0, recordings = 0, files = 0, removals = 0, bytes = 0;
			for (const [name, info] of live) {
				if (journal.excluded?.[name]) continue;
				let hash = info.hash, raw = null;
				if (!hash) {
					raw = await folder.store.read(name);
					if (!(raw instanceof Uint8Array)) continue;
					hash = await sha256(raw);
				}
				if (journal.base?.[name]?.hash === hash) continue;
				if (!raw) raw = await folder.store.read(name) || (hash ? await folder.store.read('history/blobs/' + hash) : null);
				if (raw instanceof Uint8Array) bytes += raw.byteLength;
				if (info.area === 'audio') recordings++;
				else if (info.area === 'attachments') {
					const leaf = name.slice('attachments/'.length);
					if (/\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico|heic|heif|jxl|tiff?)$/i.test(leaf)) pictures++; else files++;
				} else if (isMarkdownNote(name)) notes++;
				else files++;
			}
			for (const name of Object.keys(journal.base || {})) {
				if (name === CARDS || name === SETTINGS || settingsAsset(name) || journal.excluded?.[name]) continue;
				if (!live.has(name) && await allows(name)) removals++;
			}
			return {notes, pictures, recordings, files, removals, bytes, total: notes + pictures + recordings + files + removals};
		},
		connect({expectedConnectionId} = {}) { return once(async ticket => {
			const expected = (await readSyncState(folder)).plain;
			if (expectedConnectionId !== undefined && (expected?.connectionId ?? null) !== expectedConnectionId) throw fail('connection');
			if (expected && !samePlace(expected, record)) throw fail('connection', '', 'this folder already syncs plain files to another place: forget that connection first.');
			await active(ticket); await store.connect?.(); await active(ticket);
			const live = store.place;
			if (typeof live !== 'string' || !live) throw fail('connection');
			admittedPlace ??= live;
			let connected;
			await updateSyncState(folder, state => {
				if (expected ? !sameConnection(state.plain, expected) : state.plain !== undefined) throw fail('connection');
				connected = state.plain || {...record, connectionId: crypto.randomUUID()};
				return state.plain ? null : {...state, plain: connected};
			}, {guard: () => active(ticket)});
			bound = connected.connectionId; return Object.freeze({...record, connectionId: bound});
		}); },
		syncNow({onProgress = null} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.'); core = await ensureCore(ctx);
			try {
				if (ticket !== epoch) throw fail('cancelled');
				if (record.provider === 'companion') {
					await physical(ctx.privacy, ctx.guard, core.snapshot().files);
					await ctx.guard();
				}
				try {
					await store.resume?.(); await ctx.guard();
					if (typeof given.enqueueBatch === 'function') await ctx.remote.prepareMapping();
				} catch (error) {
					if (typeof given.enqueueBatch !== 'function' || !['network', 'timeout', 'server'].includes(error.code)) throw error;
					await ctx.guard(); await observe(core, ctx.privacy, ctx.guard); await handoff(core, ctx);
					throw error;
				}
				await ctx.guard(); await observe(core, ctx.privacy, ctx.guard);
				const idle = core.snapshot();
				if (typeof given.enqueueBatch === 'function' && !idle.batch && !Object.keys(idle.pending).length &&
					idle.files[CARDS] && !idle.base[CARDS] && Object.keys(idle.base).length) { await core.sync(); await ctx.guard(); }
				const planningOnly = ['head', 'attention', 'conflict', 'attachment', 'rename', 'revision', 'unconfirmed', 'batch_limit', 'newer', 'unreadable'];
				try { await handoff(core, ctx); }
				catch (error) {
					const snapshot = core.snapshot();
					const outcomes = snapshot.batch?.operations.map(({operation}) => snapshot.outcomes[operation.id]) || [];
					const batchDone = !snapshot.batch || snapshot.batch.operations.every(({operation}) => snapshot.outcomes[operation.id]?.acknowledged);
					const heldBatch = error.code === 'batch_pending' &&
						outcomes.some(row => row?.disposition === 'kept' && row.receipt.reason !== 'never_dispatched');
					if (heldBatch) {
						const blocked = [...new Set(snapshot.batch.operations.filter(({operation}) => !snapshot.outcomes[operation.id]?.acknowledged).map(row => row.name))];
						if (blocked.length) {
							const ids = await retire(snapshot, blocked, ctx.guard);
							if (ids.length) await core.retire(ids);
							await receive(core, ctx.remote);
							if (typeof given.acknowledgeOutbox === 'function') await core.acknowledge();
							await store.resume?.(); await ctx.guard();
						}
						const after = core.snapshot();
						if (after.batch?.operations.some(({operation}) => !after.outcomes[operation.id]?.acknowledged)) throw error;
					} else if (!planningOnly.includes(error.code) || !batchDone || Object.keys(snapshot.pending).length) {
						throw error;
					}
				}
				const priorBatchId = core.snapshot().batch?.id ?? null;
				await ctx.guard(); await core.sync({onProgress}); await ctx.guard();
				const afterSync = core.snapshot();
				if (!afterSync.batch ? Object.keys(afterSync.pending).length > 0 : afterSync.batch.id !== priorBatchId) await handoff(core, ctx);
				await ctx.guard();
				return result(core);
			} catch (error) {
				coreSlot = null;
				throw error;
			}
		}, true); },
		async forget({connectionId} = {}) {
			const stopped = await retireConnection(connectionId, true); if (!stopped) return;
			const {saved, guard} = stopped;
			await updateSyncState(folder, state => {
				if (!sameConnection(state.plain, saved)) throw fail('connection');
				const {plain, syncHistory, ...rest} = state; void plain;
				const nextHist = syncHistory && saved.connectionId ? Object.fromEntries(Object.entries(syncHistory).filter(([k]) => k !== saved.connectionId)) : null;
				return nextHist && Object.keys(nextHist).length ? {...rest, syncHistory: nextHist} : rest;
			}, {guard});
			core = null; coreSlot = null;
		},
		conflicts() { const ticket = epoch; return plainConflicts(folder, () => active(ticket)); },
		mediaChoice(target) { return once(async ticket => {
			const ctx = await context(ticket); await store.resume?.(); await ctx.guard();
			const baseChoice = await plainMediaChoice({...structuredClone(target), folder, store: ctx.remote, guard: ctx.guard});
			let localFrom = ownLabel || '', localAt = 0, remoteFrom = 'another device', remoteAt = 0;
			try {
				const entry = (await folder.read()).index.notes?.[target.file];
				if (Number.isFinite(entry?.modified) && entry.modified > 0) localAt = Math.trunc(entry.modified);
				const remoteCards = await ctx.remote.get(CARDS);
				if (remoteCards?.bytes) {
					const parsed = JSON.parse(td.decode(remoteCards.bytes));
					const devs = parsed?.devices && typeof parsed.devices === 'object' && !Array.isArray(parsed.devices) ? parsed.devices : {};
					if (!localFrom && typeof devs[record.device]?.label === 'string') localFrom = devs[record.device].label;
					const noteRow = parsed?.notes?.[target.file];
					const peers = Object.keys(devs).filter(id => id !== record.device && id !== 'files');
					const peerId = noteRow?.by && noteRow.by !== record.device ? noteRow.by : (peers.length === 1 ? peers[0] : '');
					if (peerId && typeof devs[peerId]?.label === 'string' && devs[peerId].label) remoteFrom = devs[peerId].label;
					const candAt = (peerId && noteRow?.writers?.[peerId]) || (peerId && noteRow?.by === peerId && noteRow?.at) || (peerId && devs[peerId]?.at) || 0;
					if (Number.isSafeInteger(candAt) && candAt > 0) remoteAt = candAt;
				}
			} catch {}
			return {...baseChoice, localFrom: localFrom || 'this device', ...(localAt > 0 ? {localAt} : {}), remoteFrom, ...(remoteAt > 0 ? {remoteAt} : {}), connectionId: ctx.saved.connectionId};
		}); },
		resolve(choice) { choice = structuredClone(choice); return once(async ticket => {
			const ctx = await context(ticket);
			const queueResolved = async () => {
				await observe(core, ctx.privacy, ctx.guard);
				try { await handoff(core, ctx); }
				catch (error) {
					const snap = core.snapshot();
					const done = !snap.batch || snap.batch.operations.every(({operation}) => snap.outcomes[operation.id]?.acknowledged);
					if (!done || Object.keys(snap.pending).length || !['head', 'attention', 'conflict', 'attachment', 'rename', 'revision', 'unconfirmed', 'batch_limit'].includes(error?.code)) return;
					const priorBatchId = snap.batch?.id ?? null;
					await core.sync(); await ctx.guard();
					const after = core.snapshot();
					if (!after.batch ? Object.keys(after.pending).length > 0 : after.batch.id !== priorBatchId) await handoff(core, ctx).catch(() => {});
				}
			};
			if (choice.kind !== 'media') {
				const saved = await writePlainNote({folder, ...choice, choice, guard: ctx.guard, now});
				if (typeof given.enqueueBatch === 'function') {
					core = await ensureCore(ctx);
					await store.resume?.(); await ctx.guard();
					await queueResolved();
				}
				return saved;
			}
			if (choice.connectionId !== ctx.saved.connectionId) throw fail('connection');
			core = await ensureCore(ctx);
			await store.resume?.(); await ctx.guard();
			if (typeof given.enqueueBatch === 'function') {
				await receive(core, ctx.remote);
				if (typeof given.acknowledgeOutbox === 'function') await core.acknowledge();
			}
			await observe(core, ctx.privacy, ctx.guard);
			try {
				const resolved = await resolvePlainMedia({folder, store: ctx.remote, choice, guard: ctx.guard, now, publishCopy: (name, bytes) => core.publishCopy(name, bytes)});
				if (typeof given.enqueueBatch === 'function') await queueResolved();
				return resolved;
			} catch (error) {
				if (typeof given.enqueueBatch !== 'function' || error?.code !== 'readback') throw error;
				const [dir, leaf] = String(choice.path || '').split('/'), ext = /\.[a-z0-9]{1,24}$/i.exec(leaf || '')?.[0] || '';
				const remoteCopy = dir + '/sync-' + choice.remote?.hash + ext;
				if ((dir === 'attachments' || dir === 'audio') && await allowedBy(ctx.privacy, remoteCopy) && await folder.store.read(remoteCopy) == null) {
					const got = await ctx.remote.area(dir).get(leaf);
					if (got?.bytes instanceof Uint8Array && got.rev === choice.remote?.rev && await sha256(got.bytes) === choice.remote?.hash) {
						if (dir === 'audio') await folder.createAudio('Recording.md', '', got.bytes, remoteCopy.slice(dir.length + 1), {exact: true, guard: ctx.guard});
						else await folder.createAttachment(remoteCopy.slice(dir.length + 1), got.bytes, {exact: true, guard: ctx.guard});
					}
				}
				await observe(core, ctx.privacy, ctx.guard);
				const priorBatchId = core.snapshot().batch?.id ?? null;
				await core.sync(); await ctx.guard();
				const afterSync = core.snapshot();
				if (!afterSync.batch ? Object.keys(afterSync.pending).length > 0 : afterSync.batch.id !== priorBatchId) await handoff(core, ctx);
				throw fail('waiting', choice.path, 'keeping both copies in the folder first. try again once sync finishes.');
			}
		}); },
		syncHistory({deviceLabel} = {}) { return once(async (ticket, histTicket) => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.');
			const histGuard = async () => { if (histTicket !== historyEpoch) throw fail('cancelled'); await ctx.guard(); };
			return syncNoteHistory({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: histGuard, now, deviceLabel});
		}, false, {lowPriority: true}); },
		readNoteHistory({file} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.');
			return readSyncedNoteHistory({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, file});
		}); },
		restoreNoteHistoryMedia({text, media: mediaRows} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.');
			return restoreSyncedHistoryMedia({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, text, media: mediaRows});
		}); },
		removedNotes({limit} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.');
			return listSyncedRemovedNotes({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, now, ...(limit === undefined ? {} : {limit})});
		}); },
		restoreRemovedNote(target) { target = structuredClone(target); return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder to its plain files first.');
			return restoreSyncedRemovedNote({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, target});
		}); },
		lock: () => retireConnection().then(() => {}), pause: stop,
	});
}
