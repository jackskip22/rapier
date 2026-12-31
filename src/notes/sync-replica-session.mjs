// SPDX-License-Identifier: AGPL-3.0-only
import {plainIgnoredName} from './plain-store.mjs';
import {replica, readReplicaJournal, readReplicaCheckpoint} from './sync-replica.mjs';
import {readSyncState, readSyncStateFrozenOwned, readSyncStateFrozen, updateSyncState, commitSyncCheckpoint, lockedSyncBoundary, checkpointWriteCount} from './sync-state.mjs';
import {plainConflicts, writePlainNote} from './sync-plain-conflicts.mjs';
import {plainMediaChoice, resolvePlainMedia} from './sync-plain-media.mjs';
import {withWikiPictures} from './plain-wiki-pictures.mjs';
import {syncAlone} from './sync-alone.mjs';
import {isFilePath, isRecordingFile, inFixedFolder, travels, filePaths, renamedForm} from './note-files.mjs';
import {attachmentKind} from './attachments.mjs';
import {CARDS_AREA, CARDS_ABOUT, cardPart, cardHome, cardMarks, cleanMarks, markOf} from './sync-card-parts.mjs';
import {isNoteFile, isMarkdownNote, isBuiltinSectionName, cleanAgent, cleanRemind} from './model.mjs';
import {recordingStem} from './recording-files.mjs';
import {markTrashed, reviveTrashed} from './trash.mjs';
import {sha256} from './integrity.mjs';
import {manifestName, materialize, parseCanonical, renameMark} from './history.mjs';
import {getIndexSingleNoteStep} from './owner.mjs';
import {mapImportBatch} from './import-concurrency.mjs';
import {decodePersonalSettings, encodePersonalSettingsWithAssets, PERSONAL_SETTINGS_INLINE_CAP} from './personal.mjs';
import {syncNoteHistory, readSyncedNoteHistory, restoreSyncedHistoryMedia, listSyncedRemovedNotes, restoreSyncedRemovedNote} from './sync-history.mjs';

const HOLD = 400, FEWEST = 16, MOST = 256;
const inTurns = async (rows, visit) => {
	for (let at = 0, size = FEWEST; at < rows.length; ) {
		const turn = rows.slice(at, at + size), from = performance.now();
		await visit(turn);
		at += turn.length; size = Math.max(FEWEST, Math.min(MOST, size * 4, Math.round(size * HOLD / (performance.now() - from + 1))));
	}
};
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const ROOT = '.rapier-sync-core/', CARDS = '.rapier-cards.json', SETTINGS = '.rapier-settings.json', SETTINGS_AREA = '.rapier-settings';
const fold = s => s.normalize('NFC').toLowerCase();
const nextCardAt = (clock, prev = 0) => { const n = Number(clock), t = Number.isFinite(n) ? Math.trunc(n) : 0; return Math.min(Number.MAX_SAFE_INTEGER, Math.max(t, prev < Number.MAX_SAFE_INTEGER ? prev + 1 : Number.MAX_SAFE_INTEGER)); };
const BUILTIN_COLLAPSED = Object.freeze({skills: true, pinned: false, others: false, archive: true, trash: true});
const REMIND_MAX_DATE = 8_640_000_000_000_000;
const FIELDS = ['pinned', 'colour', 'category', 'archived', 'order'];
const SPARSE_NOTE_FIELDS = ['skill', 'kind', 'files', 'agent', 'remind', 'remindDone', 'remindDoneFor', 'remindSnoozedUntil', 'by', 'writers', 'marks'];
const sameAgent = (a, b) => (!a && !b) || (!!a && !!b && a.by === b.by && a.at === b.at);
const hasNonDefaultCollapsed = col => !!col && Object.entries(BUILTIN_COLLAPSED).some(([k, def]) => (col[k] ?? def) !== def);
const notices = {config: 'sync needs the folder and its store.', connection: 'the sync folder changed.', busy: 'let the current sync finish.', cancelled: 'sync stopped. your notes, and what waits to upload, are kept.'};
const fail = (code, name = '', message = notices[code] || code) => Object.assign(new Error(message), {code, file: name});
function same(a, b) {
	if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
	if (a === b) return true;
	const words = a.length >>> 2;
	if (words && ((a.byteOffset | b.byteOffset) & 3) === 0) {
		const wa = new Uint32Array(a.buffer, a.byteOffset, words), wb = new Uint32Array(b.buffer, b.byteOffset, words);
		for (let i = 0; i < words; i++) if (wa[i] !== wb[i]) return false;
		for (let i = words << 2; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
function sameStringMap(a, b) {
	if (a === b) return true;
	if (!a || !b) return !a && !b;
	const ka = Object.keys(a), kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (let i = 0; i < ka.length; i++) { const k = ka[i]; if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false; }
	return true;
}
function sameMergeMap(a, b) {
	if (a === b) return true;
	const ka = a ? Object.keys(a) : [], kb = b ? Object.keys(b) : [];
	if (ka.length !== kb.length) return false;
	for (let i = 0; i < ka.length; i++) { const k = ka[i]; if (!Object.hasOwn(b, k) || !equal(a[k], b[k])) return false; }
	return true;
}
const media = isFilePath;
const pulledFolderCategory = name => { if (!name.includes('/')) return ''; const cat = name.slice(0, name.lastIndexOf('/')); return cat && !isBuiltinSectionName(cat) ? cat : ''; };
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
		...(row?.files ? {files: row.files} : {}),
		...(typeof row?.kind === 'string' && row.kind ? {kind: row.kind} : {}),
		...(agent ? {agent} : {}),
		...(rem || {}),
	};
};
const sameMarks = (card, entry) => entry.marks?.length ? equal(cleanMarks(card.marks), cleanMarks(entry.marks))
	: Boolean(entry.marks || entry.pulledFrom || !card.marks?.length) || card.marks.includes(markOf(entry.id));
const sameFields = (a, b) => !!a && !!b && (a.pinned === true) === (b.pinned === true) && (a.colour || '') === (b.colour || '') && (a.category || '') === (b.category || '') && (a.archived === true) === (b.archived === true) && (a.order || '') === (b.order || '') && (a.skill === true) === (b.skill === true) && (a.kind || '') === (b.kind || '') && (a.files || '') === (b.files || '') && sameAgent(cleanAgent(a.agent), cleanAgent(b.agent)) && equal(boundReminder(a), boundReminder(b));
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
	let epoch = 0, stops = 0, running = null, historyRunning = null, historyEpoch = 0, bound = connectionId, core = null, coreSlot = null, handoffs = Promise.resolve(), queuedHandoff = null;
	let cachedCardsPrior = null, cachedCardsParsed = null, cachedCardsNoteCount = -1, cachedCardsBlobId = null, cachedCardsIndex = null, observedGeneration = folder.owner?.contentGeneration ?? 0;
	let lastObserved = null, sameName = false;
	const cachedCardsEntries = new Map();
	function traceIndexNoteSteps(fromIndex, toIndex, maxHops = 16) {
		if (!fromIndex || !toIndex) return null;
		const touched = new Set();
		let cur = toIndex;
		for (let hops = 0; hops <= maxHops; hops++) {
			if (cur === fromIndex) return touched;
			const step = getIndexSingleNoteStep(cur);
			if (!step) return null;
			if (step.file !== null) touched.add(step.file);
			cur = step.base;
		}
		return null;
	}
	const active = async ticket => { await parentGuard(); if (ticket !== epoch) throw fail('cancelled'); };
	const withFolderLock = fn => {
		if (typeof folder?.locks?.request !== 'function') return fn();
		let gone = false;
		return syncAlone(folder.locks, 'rapier-notes-sync:' + (folder.scope || 'notes'), fn, {lost: () => { gone = true; epoch++; }})
			.catch(error => { throw gone ? fail('busy') : error; });
	};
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
	const againWhenMoved = pass => async ticket => {
		for (let left = 5;; left--) {
			try { return await pass(ticket); }
			catch (error) { if (error?.code !== 'changed' || !left) throw error; await active(ticket); }
		}
	};
	async function stop() {
		epoch++; stops++;
		queuedHandoff = null;
		lastObserved = null;
		const results = await Promise.allSettled([...transports].map(remote => Promise.resolve().then(() => remote.pause?.())).concat(running ? [running.catch(() => {})] : []));
		const failed = results.find(row => row.status === 'rejected');
		if (failed) throw failed.reason;
	}
	async function retire(snapshot, names, guard, keepUnknown = false, place = () => given.place, goesOn = false) {
		const check = async () => { await guard(); if (snapshot.place && place() !== snapshot.place) throw fail('destination'); };
		await check(); if (!goesOn || typeof store.resume === 'function') await store.pause?.(); await check();
		const selected = name => !names || names.includes(name), ids = new Map(), known = new Map(), fenced = new Set();
		for (const [name, row] of Object.entries(snapshot.pending || {})) { known.set(row.id, row.hash); if (selected(name)) ids.set(row.id, row.hash); }
		for (const [id, row] of Object.entries(snapshot.outcomes || {})) { known.set(id, row.operation.hash); if (!row.acknowledged && selected(row.name)) ids.set(id, row.operation.hash); }
		if (typeof given.outbox === 'function') for (const row of await given.outbox()) {
			if (!selected(row.area === 'notes' || row.area === 'files' ? row.name : row.area + '/' + row.name)) continue;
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
		const initialState = await readSyncStateFrozenOwned(folder), saved = initialState.plain;
		if (!samePlace(saved, record) || bound !== undefined && bound !== saved.connectionId) throw fail('connection', '', connectionMessage);
		bound = saved.connectionId;
		const singleOwner = typeof folder.owner?.isShared === 'function' ? () => !folder.owner.isShared() : () => false;
		let knownState = initialState;
		let knownStamp = singleOwner() ? folder.owner.syncStateStamp : -1;
		let knownWrites = checkpointWriteCount(folder.store);
		let tickState = null, tickWriteCount = -1, inFlightState = null;
		const connectionGuard = async () => {
			await active(ticket);
			const curWrites = checkpointWriteCount(folder.store);
			let state;
			if (knownState && singleOwner() && folder.owner.syncStateStamp === knownStamp && curWrites === knownWrites) {
				state = knownState;
			} else if (tickState && tickWriteCount === curWrites) {
				state = tickState;
			} else {
				if (!inFlightState) {
					const startWrites = curWrites;
					const startStamp = singleOwner() ? folder.owner.syncStateStamp : -1;
					inFlightState = readSyncStateFrozen(folder.store).then(s => {
						if (checkpointWriteCount(folder.store) === startWrites) {
							tickState = s;
							tickWriteCount = startWrites;
							queueMicrotask(() => { if (tickState === s) tickState = null; });
							if (startStamp >= 0 && singleOwner() && folder.owner.syncStateStamp === startStamp) {
								knownState = s;
								knownStamp = startStamp;
								knownWrites = startWrites;
							}
						}
						return s;
					}).finally(() => { inFlightState = null; });
				}
				state = await inFlightState;
			}
			if (!sameConnection(state.plain, saved)) throw fail('connection');
			await active(ticket);
			return state;
		};
		const lockedFiles = initialState.lockedFiles || [];
		const noLocked = lockedFiles.length === 0 && !folder.store.deviceOnly;
		const locked = await lockedSyncBoundary(folder, connectionGuard, initialState), guard = locked.guard; sameName = locked.held;
		const allAllowed = noLocked && includeMedia && includeCards;
		const privacy = {
			allAllowed,
			allows: name => {
				if (name === SETTINGS || settingsAsset(name)) return includeSettings;
				if (cardPart(name)) name = CARDS;
				if (allAllowed) return true;
				if ((!includeMedia && media(name)) || (!includeCards && name === CARDS)) return false;
				return noLocked ? true : locked.allows(name);
			},
			another: name => locked.another(name),
		};
		await active(ticket);
		let renamedCopies = null, shutHere = false;
		const followLocked = () => renamedCopies ??= (async () => {
			if (!includeCards) return;
			const nested = includeMedia ? store.area('files') : null, cards = store.area(CARDS_AREA), {index} = await folder.read({readonly: true}), parts = new Map(), seen = [];
			const agreed = saved.replica ? (await readReplicaCheckpoint(saved.replica)).base : {};
			for (const {name: file, rev, made} of (await Promise.all([store.list(), nested?.list() || []])).flat()) {
				if (!isNoteFile(file)) continue;
				const shut = !await locked.allows(file);
				if (!shut && index.notes[file] && !index.notes[file].trashed && agreed[file]?.rev === rev) continue;
				const home = cardHome(file);
				if (!parts.has(home)) { let notes = {}; try { notes = JSON.parse(td.decode((await cards.get(home.slice(CARDS_AREA.length + 1)))?.bytes)).notes || {}; } catch (error) { if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error; } parts.set(home, notes); }
				const card = Object.hasOwn(parts.get(home), file) ? parts.get(home)[file] : null, from = card?.was?.file;
				seen.push({file, made, shut, nested: file.includes('/'), card, here: Boolean(index.notes[file] && !index.notes[file].trashed), live: typeof from === 'string' && index.notes[from] && !index.notes[from].trashed});
			}
			for (const {card, file} of seen) {
				const row = typeof card?.was?.file === 'string' && card.was.file !== file && seen.find(one => one.file === card.was.file);
				if (!row || row.still) continue;
				const got = await (row.nested ? nested : store).get(row.file);
				if (got && await sha256(got.bytes) === card.was.hash) row.still = true;
			}
			await locked.follow(seen); sameName = locked.held;
			for (const row of seen) if (row.here && !row.shut && !await locked.allows(row.file)) shutHere = true;
		})();
		function guarded(target, area = '', allowHiddenAreas = false) {
			transports.add(target);
			return new Proxy({}, {get(_target, key) {
				if (key === 'place') return target === store ? given.place : target.place;
				if (key === 'area') return (includeMedia || includeCards || includeSettings || allowHiddenAreas) && typeof target.area === 'function' ? name => {
					if (name === CARDS_AREA && !includeCards || name === 'files' && !includeMedia) return null;
					if (!includeMedia && ![SETTINGS_AREA, CARDS_AREA].includes(name) && !String(name || '').startsWith('.rapier/')) throw fail('locked', String(name || ''));
					if (name === SETTINGS_AREA && !includeSettings) throw fail('locked', String(name || ''));
					return guarded(target.area(name), name === 'files' ? '' : name + '/', allowHiddenAreas);
				} : undefined;
				const value = target[key];
				if (typeof value !== 'function') return value;
				return async (...args) => {
					await guard();
					if (key === 'list' && !noLocked && (target === store || area === '')) await followLocked();
					for (const name of key === 'move' ? args.slice(0, 2) : ['get', 'put', 'remove', 'observeCreate'].includes(key) ? [args[0]] : []) {
						const check = privacy.allows(area + name);
						if (!(typeof check === 'boolean' ? check : await check)) throw fail('locked', area + name);
					}
					if (key === 'put' && args[2]?.copy && !await privacy.allows(area + args[2].copy.name)) { args[2] = {...args[2]}; delete args[2].copy; }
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
		return {saved, initialState, privacy, guard, checkActive: () => active(ticket), remote: guarded(store), historyRemote: guarded(store, '', true), get lockedSerial() { return locked.serial; }, get shutHere() { return shutHere; }};
	}
	async function allowedBy(privacy, name) {
		const check = privacy.allows(name);
		return typeof check === 'boolean' ? check : await check;
	}
	const noteHashMemo = new WeakMap();
	async function physical(privacy, guard, known, removedMedia = null, alreadyGuarded = false) {
		if (!alreadyGuarded) await guard();
		const seenGen = folder.owner?.contentGeneration ?? 0;
		const snapshot = await folder.read({readonly: true}), out = {}, notes = snapshot.index.notes, noteKeys = Object.keys(notes);
		observedGeneration = seenGen;
		for (let i = 0; i < noteKeys.length; i++) {
			const name = noteKeys[i], entry = notes[name];
			if (entry.trashed || plainIgnoredName(name) || (!privacy.allAllowed && !await allowedBy(privacy, name))) continue;
			if (Object.isFrozen(entry)) {
				const memo = noteHashMemo.get(entry);
				if (memo) { out[name] = memo; continue; }
			}
			const revision = /^sha256:([0-9a-f]{64})$/.exec(entry.revision || '');
			if (revision) {
				const cell = Object.freeze({hash: revision[1]});
				if (Object.isFrozen(entry)) noteHashMemo.set(entry, cell);
				out[name] = cell;
				continue;
			}
			const bytes = await folder.store.read(name);
			if (!(bytes instanceof Uint8Array)) throw fail('changed', name);
			out[name] = {hash: await sha256(bytes), bytes};
		}
		const fileList = (await folder.store.list('files')).filter(path => isFilePath(path) && !plainIgnoredName(path.slice(path.lastIndexOf('/') + 1)));
		const waiting = new Set();
		if (fileList.length) for (const file of (snapshot.listing || await folder.store.list()).filter(entry => entry.endsWith('.json') && recordingStem(entry))) {
			try { const raw = await folder.store.read(file), marker = raw && JSON.parse(td.decode(raw)); if (marker && marker.state !== 'recording' && marker.path) waiting.add(marker.path); } catch {}
		}
		const unsure = fileList.filter(path => !known[path] && (waiting.has(path) || !inFixedFolder(path))), linked = new Set();
		if (unsure.length) {
			const there = new Set(fileList);
			for (const [note, entry] of Object.entries(snapshot.index.notes)) if (!entry.trashed && isMarkdownNote(note)) {
				const body = out[note]?.bytes || await folder.store.read(note);
				if (body) try { for (const path of filePaths(td.decode(body), note, path => there.has(path))) linked.add(path); } catch {}
			}
		}
		const folders = new Set(Object.values(snapshot.index.notes).flatMap(row => row.files ? [row.files] : []));
		const unkept = new Set(unsure.filter(path => waiting.has(path) ? !linked.has(path) : !travels(path, linked, folders)));
		const revivals = new Set(snapshot.index.assetRevivals || []), tombstoned = new Set();
		for (const [id, row] of Object.entries(snapshot.index.assetTombstones || {})) {
			if (row?.file && row.content && !revivals.has(id)) tombstoned.add(row.file.normalize('NFC').toLowerCase() + ':' + row.content);
		}
		for (const path of fileList) {
			if (unkept.has(path) || !privacy.allAllowed && !await allowedBy(privacy, path)) continue;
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
		await guard(); return {snapshot, files: out, fileList};
	}
	const pendingArrivals = new Map();
	async function cardBytes(snapshot, prior, privacy, uncheckpointedPulls = null, editedNotes = null, {awaitingFirstCards = false, connectionId: activeConnectionId = null, renamed = null, taken = null, agreed = null} = {}) {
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
				cachedCardsEntries.clear();
				cachedCardsNoteCount = Object.keys(old.notes).filter(isNoteFile).length;
			}
		}
		const oldNotes = old.notes;
		if (prior && !awaitingFirstCards && (!uncheckpointedPulls || !uncheckpointedPulls.size) && (!(ownLabel && record.device && record.device !== 'files') || !editedNotes || !editedNotes.size)) {
			const fastSections = snapshot.index.sections || [];
			const fastList = fastSections.map(row => row.name);
			const fastSecCol = {};
			for (const row of fastSections) if (row.collapsed === true) fastSecCol[row.name] = true;
			const oldSecCol = {};
			if (old.sections.collapsed && typeof old.sections.collapsed === 'object' && !Array.isArray(old.sections.collapsed)) {
				for (const [k, v] of Object.entries(old.sections.collapsed)) if (v === true) oldSecCol[k] = true;
			}
			const fastNonDefCol = {};
			for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
				const cur = snapshot.index.collapsed?.[k] ?? def;
				if (cur !== def) fastNonDefCol[k] = cur;
			}
			const oldNonDefCol = {};
			if (old.collapsed && typeof old.collapsed === 'object' && !Array.isArray(old.collapsed)) {
				for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
					const prev = old.collapsed[k] ?? def;
					if (prev !== def) oldNonDefCol[k] = prev;
				}
			}
			if (sameStringList(fastList, old.sections.list) && equal(fastSecCol, oldSecCol) && equal(fastNonDefCol, oldNonDefCol)) {
				let activeNotes = 0, fastUnchanged = true;
				for (const [name, entry] of Object.entries(snapshot.index.notes)) {
					if (entry.trashed || plainIgnoredName(name)) continue;
					const check = privacy.allows(name);
					if (!(typeof check === 'boolean' ? check : await check)) continue;
					activeNotes++;
					if (cachedCardsEntries.get(name) === entry) continue;
					const was = oldNotes[name];
					if (!was || !sameFields(was, fields(entry)) || !sameMarks(was, entry)) { fastUnchanged = false; break; }
					if (Object.isFrozen(entry)) cachedCardsEntries.set(name, entry);
				}
				if (fastUnchanged && activeNotes === cachedCardsNoteCount) {
					let nonNotesUnchanged = true;
					for (const name of Object.keys(oldNotes)) {
						if (isNoteFile(name)) continue;
						const check = privacy.allows(name);
						if (!(typeof check === 'boolean' ? check : await check)) { nonNotesUnchanged = false; break; }
					}
					if (nonNotesUnchanged) return prior;
				}
			}
		}
		const rawNotes = {}, pulledCats = new Set(), authoredCats = new Set();
		const marksOf = entry => entry.marks?.length ? entry.marks : entry.pulledFrom || entry.marks ? [] : [markOf(entry.id)];
		const another = (file, entry) => { const had = cleanMarks(oldNotes[file]?.marks), has = marksOf(entry); return had.length > 0 && has.length > 0 && !has.some(mark => had.includes(mark)); };
		const changedPlaces = (name, entry) => {
			if (!agreed?.[name] || !oldNotes[name] || !another(name, entry)) return undefined;
			const has = marksOf(entry), file = Object.keys(oldNotes).find(other => other !== name && agreed[other]?.hash && cleanMarks(oldNotes[other].marks).some(mark => has.includes(mark)));
			const there = file && snapshot.index.notes[file];
			return there && !there.trashed && another(file, there) ? {file, hash: agreed[file].hash, at: now()} : undefined;
		};
		let anyFieldChanged = false;
		for (const [name, entry] of Object.entries(snapshot.index.notes)) {
			if (entry.trashed || plainIgnoredName(name)) continue;
			if (uncheckpointedPulls && uncheckpointedPulls.size && uncheckpointedPulls.has(name)) continue;
			const check = privacy.allows(name);
			if (!(typeof check === 'boolean' ? check : await check)) continue;
			const was = taken?.has(name) ? undefined : oldNotes[name], moved = renamed?.get(name) || changedPlaces(name, entry);
			const pf = awaitingFirstCards && (!was || !was.order) && entry.pulledFrom?.connectionId === activeConnectionId ? entry.pulledFrom : null;
			const pfCat = typeof pf?.category === 'string' ? pf.category : (pf ? pulledFolderCategory(name) : '');
			if (pf && !was && typeof pf.order === 'string' && !editedNotes?.has(name) && sameFields(entry, {order: pf.order, ...(pfCat ? {category: pfCat} : {})})) {
				if (pfCat) pulledCats.add(pfCat.toLowerCase());
				continue;
			}
			if (entry.category) {
				if (pf && pfCat && entry.category === pfCat) pulledCats.add(pfCat.toLowerCase());
				else authoredCats.add(entry.category.toLowerCase());
			}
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
			const anew = !entry.pulledFrom && !entry.marks && was?.marks && !cleanMarks(was.marks).includes(markOf(entry.id));
			const marks = anew ? [markOf(entry.id)] : [entry.marks, was?.marks, moved && cardMarks(moved.file, oldNotes[moved.file])].map(cleanMarks).find(list => list.length) || (was || entry.pulledFrom || entry.marks ? [] : [markOf(entry.id)]);
			const unchanged = was && sameFields(was, value) && writerSame;
			if (!unchanged || !equal(cleanMarks(was.marks), marks)) anyFieldChanged = true;
			const extra = was ? Object.fromEntries(Object.entries(was).filter(([k]) => k !== 'at' && !(anew && k === 'was') && !FIELDS.includes(k) && !SPARSE_NOTE_FIELDS.includes(k)).sort(([a], [b]) => a.localeCompare(b))) : {};
			rawNotes[name] = {at: unchanged ? was.at : nextCardAt(now(), was?.at || 0), ...value, ...(by ? {by} : {}), ...(writers && Object.keys(writers).length ? {writers} : {}), ...extra, ...(moved ? {was: moved} : {}), ...(marks.length ? {marks} : {})};
		}
		for (const [name, row] of Object.entries(oldNotes)) {
			const from = snapshot.index.notes[row?.was?.file];
			if (isNoteFile(name) && !(from && !from.trashed && !snapshot.index.notes[name])) continue;
			const check = privacy.allows(name);
			if (typeof check === 'boolean' ? check : await check) rawNotes[name] = row;
		}
		const notes = Object.fromEntries(Object.entries(rawNotes).sort(([a], [b]) => a.localeCompare(b)));
		const oldSecSet = awaitingFirstCards ? new Set(old.sections.list.map(s => s.toLowerCase())) : null;
		const visibleSections = awaitingFirstCards
			? (snapshot.index.sections || []).filter(row => row.collapsed === true || oldSecSet.has(row.name.toLowerCase()) || !pulledCats.has(row.name.toLowerCase()) || authoredCats.has(row.name.toLowerCase()))
			: (snapshot.index.sections || []);
		const list = visibleSections.map(row => row.name);
		const secCollapsed = {};
		for (const row of visibleSections) if (row.collapsed === true) secCollapsed[row.name] = true;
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
		cachedCardsEntries.clear();
		cachedCardsNoteCount = Object.keys(notes).filter(isNoteFile).length;
		if (!awaitingFirstCards && (!uncheckpointedPulls || !uncheckpointedPulls.size)) {
			for (const [name, entry] of Object.entries(snapshot.index.notes)) {
				if (!entry.trashed && Object.hasOwn(notes, name) && Object.isFrozen(entry) && sameFields(notes[name], fields(entry)) && sameMarks(notes[name], entry)) cachedCardsEntries.set(name, entry);
			}
		}
		return encoded;
	}
	async function renamedFrom(to, entry) {
		const out = new Set();
		if (!entry?.canonicalHistory) return out;
		const {ledger, manifest} = parseCanonical(await folder.store.read('history/' + manifestName(entry.id)), {noteId: entry.id, now: now()});
		if (ledger.sha256 !== entry.canonicalHistory || manifest.file !== to) throw fail('changed', to);
		const versions = manifest.versions;
		if (versions.at(-1)?.file === to) for (let i = versions.length - 2; i >= 0 && (versions[i].file === versions[i + 1].file || versions[i + 1].reason === 'rename'); i--) out.add(await renameMark(versions[i].file, versions[i].hash));
		for (const mark of manifest.renamedFrom || []) out.add(mark);
		return out;
	}
	let scanning = false, observingSettings = false;
	async function observe(r, privacy, guard, {settling = false, initialGuardedState = null} = {}) {
		const guardedState = initialGuardedState || await guard();
		const saved = (guardedState?.v === 1 ? guardedState : await readSyncStateFrozen(folder.store)).plain;
		const excluded = [];
		if (!privacy.allAllowed) {
			const live0 = typeof r.peek === 'function' ? r.peek() : r.snapshot();
			for (const name of new Set([...Object.keys(live0.files), ...Object.keys(live0.base), ...Object.keys(live0.pending)])) if (!await allowedBy(privacy, name)) excluded.push(name);
			if (excluded.length) { const ids = await retire(r.snapshot(), excluded, guard, false, undefined, true); if (ids.length) await r.retire(ids); await r.exclude(excluded); await store.resume?.(); await guard(); }
		}
		const live1 = typeof r.peek === 'function' ? r.peek() : r.snapshot();
		const omission = live1.excluded;
		if (privacy.allAllowed && !includeSettings && !saved?.removedMedia && lastObserved && lastObserved.core === r && lastObserved.seq === live1.seq && !Object.keys(omission).length && (!includeCards || settling || !!live1.base?.[CARDS_ABOUT])) {
			const seenGen = folder.owner?.contentGeneration ?? 0;
			const snap = await folder.read({readonly: true});
			const stepFiles = !Object.keys(snap.index.assetTombstones || {}).length ? traceIndexNoteSteps(lastObserved.index, snap.index) : null;
			if (stepFiles !== null) {
				const fileList = (await folder.store.list('files')).filter(path => isFilePath(path) && !plainIgnoredName(path.slice(path.lastIndexOf('/') + 1)));
				const noMarkers = !fileList.length || !(snap.listing || []).some(e => e.endsWith('.json') && recordingStem(e));
				let canFast = noMarkers && sameStringList(fileList, lastObserved.fileList);
				const noteRevs = [];
				if (canFast) {
					for (const f of stepFiles) {
						const prevE = lastObserved.index.notes[f], curE = snap.index.notes[f];
						const rev = curE && !curE.trashed && !plainIgnoredName(f) ? /^sha256:([0-9a-f]{64})$/.exec(curE.revision || '') : null;
						if (!prevE || prevE.trashed || !rev || !Object.hasOwn(live1.files, f)) { canFast = false; break; }
						noteRevs.push([f, rev[1]]);
					}
				}
				if (canFast) {
					observedGeneration = seenGen;
					const fastSaves = [], editedNotes = new Set();
					for (const [f, hash] of noteRevs) {
						if (live1.files[f] !== hash) {
							const bytes = await folder.store.read(f);
							if (!(bytes instanceof Uint8Array)) throw fail('changed', f);
							fastSaves.push([f, bytes]);
							if (isNoteFile(f)) editedNotes.add(f);
						}
					}
					await guard();
					if (includeCards) {
						const cardsId = live1.files[CARDS];
						let cardsUnchanged = false;
						const needsWriterStamp = Boolean(ownLabel && record.device && record.device !== 'files' && editedNotes.size);
						if (!needsWriterStamp && cardsId && cardsId === cachedCardsBlobId && cachedCardsPrior && cachedCardsParsed && traceIndexNoteSteps(cachedCardsIndex, snap.index) !== null) {
							const fastSections = snap.index.sections || [];
							const secOk = sameStringList(fastSections.map(row => row.name), cachedCardsParsed.sections.list);
							if (secOk) {
								const fastSecCol = {}, oldSecCol = {};
								for (const row of fastSections) if (row.collapsed === true) fastSecCol[row.name] = true;
								if (cachedCardsParsed.sections.collapsed && typeof cachedCardsParsed.sections.collapsed === 'object' && !Array.isArray(cachedCardsParsed.sections.collapsed)) {
									for (const [k, v] of Object.entries(cachedCardsParsed.sections.collapsed)) if (v === true) oldSecCol[k] = true;
								}
								const fastNonDefCol = {}, oldNonDefCol = {};
								for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
									const cur = snap.index.collapsed?.[k] ?? def;
									if (cur !== def) fastNonDefCol[k] = cur;
									const prev = cachedCardsParsed.collapsed?.[k] ?? def;
									if (prev !== def) oldNonDefCol[k] = prev;
								}
								if (equal(fastSecCol, oldSecCol) && equal(fastNonDefCol, oldNonDefCol)) {
									cardsUnchanged = true;
									for (const [f] of noteRevs) {
										const was = cachedCardsParsed.notes[f];
										if (!was || !sameFields(was, fields(snap.index.notes[f])) || !sameMarks(was, snap.index.notes[f])) { cardsUnchanged = false; break; }
									}
									if (cardsUnchanged) cachedCardsIndex = snap.index;
								}
							}
						}
						if (!cardsUnchanged && (cardsId || typeof given.enqueueBatch !== 'function' || Object.keys(snap.index.notes).length || snap.index.sections?.length || hasNonDefaultCollapsed(snap.index.collapsed))) {
							const old = cardsId && (cardsId === cachedCardsBlobId && cachedCardsPrior ? cachedCardsPrior : await folder.store.read('history/blobs/' + cardsId));
							const bytes = await cardBytes(snap, old, privacy, null, editedNotes, {awaitingFirstCards: false, connectionId: saved?.connectionId, agreed: live1.base});
							if (!same(old, bytes)) fastSaves.push([CARDS, bytes]);
							else if (cardsId) { cachedCardsBlobId = cardsId; cachedCardsIndex = snap.index; }
						}
					}
					if (fastSaves.length) {
						scanning = true;
						try {
							if (typeof r.saveBatch === 'function') await r.saveBatch(fastSaves, [], []);
							else for (const [f, b] of fastSaves) await r.save(f, b);
						} finally { scanning = false; }
					}
					const afterFast = typeof r.peek === 'function' ? r.peek() : r.snapshot();
					if (afterFast.files[CARDS] && cachedCardsPrior) { cachedCardsBlobId = afterFast.files[CARDS]; cachedCardsIndex = snap.index; }
					lastObserved = {core: r, seq: afterFast.seq, index: snap.index, fileList};
					return;
				}
			}
		}
		const prior = {...live1.files}, here = await physical(privacy, guard, prior, saved?.removedMedia, excluded.length === 0);
		const inclusions = Object.keys(here.files).filter(name => omission[name]);
		if (inclusions.length && typeof r.saveBatch !== 'function') for (const name of inclusions) await r.include(name);
		const gone = Object.keys(prior).filter(name => name !== CARDS && !cardPart(name) && name !== SETTINGS && !settingsAsset(name) && !Object.hasOwn(here.files, name));
		const added = Object.keys(here.files).filter(name => !Object.hasOwn(prior, name));
		const listed = new Set([...Object.keys(here.snapshot.index.notes), ...here.fileList]), arrived = new Set(added.map(fold));
		for (const name of gone) if (!listed.has(name) && !arrived.has(fold(name)) && !plainIgnoredName(name.slice(name.lastIndexOf('/') + 1)) && (isNoteFile(name) || isFilePath(name)) && await folder.store.read(name)) throw fail('changed', name);
		const uncheckpointedPulls = new Set(), editedNotes = new Set(), renamedCards = new Map(), batchSaves = [];
		const journaled = r.snapshot().base, kept = Object.entries(here.snapshot.index.notes).filter(([, entry]) =>
			entry?.pulledFrom && !entry.pulledFrom.kept && entry.pulledFrom.connectionId === saved?.connectionId && journaled[entry.pulledFrom.file || '']).map(([file]) => file);
		if (kept.length) {
			const actual = (await folder.read()).index, marked = structuredClone(actual);
			for (const file of kept) if (marked.notes[file]?.pulledFrom) marked.notes[file].pulledFrom = {...marked.notes[file].pulledFrom, kept: true};
			const quiet = (folder.owner?.contentGeneration ?? 0) === observedGeneration;
			await folder.metadata(actual, marked, {guard});
			if (quiet && (folder.owner?.contentGeneration ?? 0) === observedGeneration + 2) observedGeneration += 2;
		}
		const keptNow = new Set(kept);
		let batchBytes = 0;
		const MAX_BATCH_MEDIA_BYTES = 4 * 1024 * 1024;
		scanning = true;
		try {
			const origins = new Map(), goneNotes = gone.filter(isNoteFile);
			const taken = Object.keys(prior).filter(name => isNoteFile(name) && here.files[name] && here.files[name].hash !== prior[name]);
			if (goneNotes.length || taken.length) for (const name of added) if (isNoteFile(name)) {
				try { for (const key of await renamedFrom(name, here.snapshot.index.notes[name])) if (!origins.has(key)) origins.set(key, name); }
				catch (error) { if (goneNotes.some(from => fold(from) === fold(name))) throw error; }
			}
			for (const from of goneNotes) {
				let to = origins.get(await renameMark(from, prior[from]));
				if (!added.includes(to)) {
					const matches = added.filter(name => isNoteFile(name) && here.files[name].hash === prior[from]);
					if (matches.length !== 1 || gone.filter(name => prior[name] === prior[from]).length !== 1) continue;
					to = matches[0];
				}
				if (inclusions.includes(to)) { await r.include(to); inclusions.splice(inclusions.indexOf(to), 1); }
				await r.rename(from, to, {unseen: true});
				prior[to] = prior[from]; delete prior[from];
				gone.splice(gone.indexOf(from), 1); added.splice(added.indexOf(to), 1);
			}
			for (const from of taken) {
				const to = origins.get(await renameMark(from, prior[from]));
				if (added.includes(to) && journaled[from]) renamedCards.set(to, {file: from, hash: journaled[from].hash, at: now()});
			}
			if (typeof r.recoverPulled === 'function' && saved?.connectionId) {
				const knownBase = r.snapshot().base;
				for (const [file, entry] of Object.entries(here.snapshot.index.notes)) {
					const pf = entry?.pulledFrom;
					if (!entry?.trashed || pf?.connectionId !== saved.connectionId || !pf.file || !await allowedBy(privacy, pf.file)) continue;
					const agreed = knownBase[pf.file];
					if (agreed && pf.file === file && agreed.hash !== pf.hash && typeof agreed.rev === 'string' && (!prior[file] || gone.includes(file)) && /^sha256:[0-9a-f]{64}$/.test(entry.revision || '')) {
						const actual = (await folder.read()).index, kept = actual.notes[file];
						if (kept?.trashed && equal(kept.pulledFrom, pf) && kept.revision === entry.revision) {
							const next = markTrashed(actual, file, {digest: kept.revision.slice(7), now: kept.trashedAt ?? now()}), {id, ...rest} = pf;
							next.notes[file].pulledFrom = {...rest, hash: agreed.hash, rev: agreed.rev, size: agreed.size, ...(agreed.id ? {id: agreed.id} : {})};
							await folder.metadata(actual, next, {guard});
						}
					}
					if (prior[pf.file] || agreed) continue;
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
			const hereKeys = Object.keys(here.files);
			for (let hi = 0; hi < hereKeys.length; hi++) { const name = hereKeys[hi], row = here.files[name]; if (prior[name] !== row.hash) {
				if (!prior[name] && media(name) && saved?.pulledMedia && typeof r.recoverPulled === 'function') {
					const pm = saved.pulledMedia[await sha256(name)];
					if (pm?.hash === row.hash) {
						await r.recoverPulled(name, pm.hash, pm);
						prior[name] = pm.hash;
						continue;
					}
				}
				const entry = here.snapshot.index.notes[name];
				if (!prior[name] && isNoteFile(name) && entry?.pulledFrom?.connectionId === saved?.connectionId && !entry.pulledFrom.kept && !keptNow.has(name) && entry?.canonicalHistory && typeof r.recoverPulled === 'function') {
					const raw = await folder.store.read('history/' + manifestName(entry.id));
					if (raw) {
						const {ledger, manifest} = parseCanonical(raw, {noteId: entry.id, now: now()});
						const pf = entry.pulledFrom, origin = pf.file || name;
						const pulledHash = ledger.records[0]?.transaction?.operation === 'notes.sync.pull' ? manifest.versions[0]?.hash : ledger.start.text !== '' ? pf.hash : null;
						if (ledger.sha256 === entry.canonicalHistory && pulledHash) {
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
				if (typeof r.saveBatch === 'function') {
					if (!media(name)) {
						batchSaves.push([name, bytes]);
						batchBytes += bytes.byteLength;
					} else if (bytes.byteLength > MAX_BATCH_MEDIA_BYTES) {
						if (batchSaves.length) { await r.saveBatch(batchSaves.splice(0), [], []); batchBytes = 0; }
						await r.save(name, bytes);
					} else {
						if (batchSaves.length && batchBytes + bytes.byteLength > MAX_BATCH_MEDIA_BYTES) {
							await r.saveBatch(batchSaves.splice(0), [], []);
							batchBytes = 0;
						}
						batchSaves.push([name, bytes]);
						batchBytes += bytes.byteLength;
					}
				} else await r.save(name, bytes);
			} }
			if (typeof r.saveBatch !== 'function') for (const name of gone) await r.remove(name);
			if (includeCards) {
			if (omission[CARDS]) {
				if (typeof r.saveBatch === 'function') inclusions.push(CARDS);
				else await r.include(CARDS);
			}
			const cardsSnap = typeof r.peek === 'function' ? r.peek() : r.snapshot(), cards = cardsSnap.files[CARDS], awaitingFirstCards = !settling && !cardsSnap.base?.[CARDS_ABOUT];
			const hasPulledHere = awaitingFirstCards && Object.values(here.snapshot.index.notes).some(e => !e?.trashed && e?.pulledFrom?.connectionId === saved?.connectionId);
			if (cards || typeof given.enqueueBatch !== 'function' || Object.keys(here.files).some(isNoteFile) || here.snapshot.index.sections?.length || hasNonDefaultCollapsed(here.snapshot.index.collapsed)) {
				const old = cards && await folder.store.read('history/blobs/' + cards);
				const bytes = await cardBytes(here.snapshot, old, privacy, uncheckpointedPulls, editedNotes, {awaitingFirstCards, connectionId: saved?.connectionId, agreed: cardsSnap.base, renamed: renamedCards, taken: new Set([...renamedCards.values()].map(row => row.file))});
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
				const snap = typeof r.peek === 'function' ? r.peek() : r.snapshot(), snapFiles = snap.files;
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
		} finally { scanning = false; }
		if (privacy.allAllowed && !includeSettings && !uncheckpointedPulls.size && !saved?.removedMedia) {
			const afterObs = typeof r.peek === 'function' ? r.peek() : r.snapshot();
			if (!Object.keys(afterObs.excluded).length && (!includeCards || !!afterObs.base?.[CARDS_ABOUT])) {
				if (afterObs.files[CARDS] && cachedCardsPrior) { cachedCardsBlobId = afterObs.files[CARDS]; cachedCardsIndex = here.snapshot.index; }
				lastObserved = {core: r, seq: afterObs.seq, index: here.snapshot.index, fileList: here.fileList};
			} else lastObserved = null;
		} else lastObserved = null;
	}
	async function openCoreSlot(initialCtx) {
		let activeCtx = initialCtx;
		let head, lastJournalKey = null, lastJournalParsed = null, tainted = false;
		const arrivals = new Map(), deferredMedia = new Map(), stagedBatchBlobs = new Map();
		let stagedBatchBytes = 0;
		const flushStagedBlobs = async () => {
			while (stagedBatchBlobs.size) await inTurns([...stagedBatchBlobs], async turn => {
				await writeCoreBlobs(turn.map(([f, b]) => [ROOT + 'bytes/' + f.slice('history/blobs/'.length), b]));
				for (const [f, b] of turn) if (stagedBatchBlobs.get(f) === b && stagedBatchBlobs.delete(f)) stagedBatchBytes -= b.byteLength;
			});
		};
		const guard = () => activeCtx.guard();
		const privacy = {
			get allAllowed() { return Boolean(activeCtx.privacy.allAllowed); },
			allows: name => activeCtx.privacy.allows(name),
		};
		const remote = new Proxy({}, {
			get(_target, key) { const r = activeCtx.remote; return r ? r[key] : undefined; },
			has(_target, key) { const r = activeCtx.remote; return r ? key in r : false; },
		});
		const readWithState = async () => {
			const guarded = await guard();
			const full = guarded?.v === 1 ? guarded : await readSyncStateFrozen(folder.store);
			const held = full.plain;
			if (!sameConnection(held, activeCtx.saved)) throw fail('connection');
			return {replica: held.replica || null, full};
		};
		const read = async () => (await readWithState()).replica;
		const blobPath = key => {
			const match = /^\.rapier-sync-core\/bytes\/([0-9a-f]{64})$/.exec(key);
			if (!match) throw fail('journal');
			return 'history/blobs/' + match[1];
		};
		const bytesOf = async id => stagedBatchBlobs.get('history/blobs/' + id)?.slice() ?? folder.store.read('history/blobs/' + id);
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
				const writes = await mapImportBatch([...unique], async ([file, bytes]) => {
					const old = await folder.store.read(file);
					if (old && !same(old, bytes)) throw fail('storage', file);
					return old ? null : {file, bytes, createOnly: true};
				});
				return {kind: 'sync-core-bytes', index, writes: writes.filter(Boolean)};
			}, {brief: true, syncOnly: true, admissionGuard: guard});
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
			const cardsChanged = next.files[CARDS] !== before.files[CARDS];
			const actual = (await folder.read()).index, wanted = structuredClone(actual), hasCardsBase = Boolean(before.files[CARDS]);
			for (const [name, row] of Object.entries(desired.notes)) {
				if (!wanted.notes[name] || wanted.notes[name].trashed || !await allowedBy(privacy, name)) continue;
				const entry = actual.notes[name], arrived = arrivals.get(name) || pendingArrivals.get(name);
				if (!cardsChanged && !baseline.has(name) && arrived?.id !== entry.id) continue;
				const pf = entry?.pulledFrom?.connectionId === activeCtx.saved?.connectionId ? entry.pulledFrom : null;
				const pfCat = typeof pf?.category === 'string' ? pf.category : (pf ? pulledFolderCategory(name) : '');
				const pfBase = typeof pf?.order === 'string' ? {order: pf.order, ...(pfCat ? {category: pfCat} : {})} : null;
				const base = baseline.get(name) || (!old.notes[name]
					? (arrived?.id === entry.id ? fields(arrived) : pfBase ? fields(pfBase) : fields(undefined))
					: (!old.notes[name].order && pfBase ? {...fields(old.notes[name]), order: pf.order, ...(!old.notes[name].category && pfCat ? {category: pfCat} : {})} : fields(old.notes[name])));
				const cur = fields(actual.notes[name]), des = fields(row);
				for (const field of FIELDS) if (Object.hasOwn(row, field)) {
					if (field === 'order' && !row.order) continue;
					if (cur[field] !== base[field] && cur[field] !== des[field]) throw fail('changed', CARDS);
					wanted.notes[name][field] = row[field];
				}
				const curSkill = cur.skill === true, baseSkill = base.skill === true, wantSkill = des.skill === true;
				if (curSkill !== baseSkill && curSkill !== wantSkill) throw fail('changed', CARDS);
				wanted.notes[name].skill = wantSkill;
				const marks = await privacy.another?.(name) ? [markOf(wanted.notes[name].id)] : cleanMarks(row.marks);
				if (marks.length && !(entry.marks?.length && equal(marks, cleanMarks(old.notes[name]?.marks)))) wanted.notes[name].marks = marks;
				const curFiles = cur.files || '', baseFiles = base.files || '', wantFiles = des.files || '';
				if (wantFiles !== baseFiles && curFiles === baseFiles) { if (wantFiles) wanted.notes[name].files = wantFiles; else delete wanted.notes[name].files; }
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
			if (cardsChanged) {
				const autoPulledCats = new Set();
				for (const [file, entry] of Object.entries(actual.notes)) {
					if (entry?.trashed || old.notes[file]) continue;
					const arrived = arrivals.get(file) || pendingArrivals.get(file);
					if (!baseline.has(file) && arrived?.id !== entry.id && entry?.pulledFrom?.connectionId !== activeCtx.saved?.connectionId) continue;
					const cat = typeof entry?.pulledFrom?.category === 'string' ? entry.pulledFrom.category : pulledFolderCategory(file);
					if (cat) autoPulledCats.add(cat.toLowerCase());
				}
				const oldSecLower = new Set(old.sections.list.map(s => s.toLowerCase()));
				const isAutoPulled = row => !oldSecLower.has(row.name.toLowerCase()) && row.collapsed !== true && autoPulledCats.has(row.name.toLowerCase());
				const current = actual.sections.map(row => row.name);
				const userCurrent = actual.sections.filter(row => !isAutoPulled(row)).map(row => row.name);
				if (!equal(userCurrent, old.sections.list) && !equal(current, desired.sections.list)) throw fail('changed', CARDS);
				const sections = new Map(actual.sections.map(row => [row.name, row]));
				const desiredSecLower = new Set(desired.sections.list.map(s => s.toLowerCase()));
				wanted.sections = [
					...desired.sections.list.map(name => {
						const existing = sections.get(name);
						const wantCol = hasCardsBase || Object.hasOwn(desired.sections, 'collapsed') ? desired.sections.collapsed?.[name] === true : existing?.collapsed === true;
						if (existing && hasCardsBase) {
							const curCol = existing.collapsed === true, baseCol = old.sections.collapsed?.[name] === true;
							if (curCol !== baseCol && curCol !== wantCol) throw fail('changed', CARDS);
						}
						return existing ? {...existing, name, collapsed: wantCol} : {name, collapsed: wantCol};
					}),
					...actual.sections.filter(row => isAutoPulled(row) && !desiredSecLower.has(row.name.toLowerCase())),
				];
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
		async function project(before, next, knownPlain = undefined) {
			if (sameStringMap(before.files, next.files) && sameMergeMap(before.merges, next.merges)) {
				const heldRemoved = (knownPlain !== undefined ? knownPlain : (await readSyncStateFrozen(folder.store)).plain)?.removedMedia;
				if (heldRemoved && Object.keys(heldRemoved).length) {
					for (const path of await folder.store.list('files')) {
						const expected = heldRemoved[await sha256(path)];
						if (expected && !deferredMedia.has(path)) deferredMedia.set(path, expected);
					}
				}
				for (const [name, expected] of [...deferredMedia]) {
					if (Object.hasOwn(next.files, name) || next.excluded?.[name]) { deferredMedia.delete(name); continue; }
					if (!await allowedBy(privacy, name)) continue;
					if (await folder.removeSyncedMedia(name, expected, {guard})) deferredMedia.delete(name);
				}
				observedGeneration = folder.owner?.contentGeneration ?? 0;
				return;
			}
			const saved = activeCtx.saved;
			const movedOn = name => { if (scanning) throw fail('changed', name); };
			const baseline = new Map(), handled = new Set();
			const gone = Object.keys(before.files).filter(name => isNoteFile(name) && !Object.hasOwn(next.files, name));
			const added = Object.keys(next.files).filter(name => isNoteFile(name) && !Object.hasOwn(before.files, name));
			for (const from of gone) {
				if (!await allowedBy(privacy, from)) continue;
				const wordsAt = async (name, id) => { const bytes = /\.md$/i.test(name) && await bytesOf(id); if (!bytes) return id; try { return renamedForm(td.decode(bytes), name); } catch { return id; } };
				let matches = added.filter(to => next.files[to] === before.files[from]);
				if (!matches.length && /\.md$/i.test(from)) {
					const words = await wordsAt(from, before.files[from]);
					for (const to of added) if (await wordsAt(to, next.files[to]) === words) matches.push(to);
				}
				let said;
				if (!matches.length && includeCards && next.files[CARDS]) {
					const rows = JSON.parse(td.decode(await bytesOf(next.files[CARDS]))).notes;
					said = added.find(to => rows?.[to]?.was?.file === from && rows[to].was.hash === before.files[from]);
					if (said) matches = [said];
				}
				if (matches.length !== 1 || !said && gone.filter(name => before.files[name] === before.files[from]).length !== 1) continue;
				const to = matches[0]; if (!await allowedBy(privacy, to)) continue;
				const state = await folder.read(), source = state.index.notes[from], target = state.index.notes[to];
				if (source && !source.trashed) {
					movedOn(from);
					if (target && !target.trashed) throw fail('taken', to);
					const digest = await sha256(await folder.store.read(from));
					if (digest !== before.files[from] && next.files[to] !== before.files[from]) throw fail('changed', from);
					const receipt = await folder.rename({file: from, id: source.id, expectedDigest: digest, wanted: to, ...(next.files[to] !== before.files[from] ? {text: td.decode(await bytesOf(next.files[to]))} : {})}, {guard});
					if (receipt.file !== to) throw fail('taken', to);
					baseline.set(to, fields(receipt.index.notes[to]));
				} else if (!target || target.trashed || await sha256(await folder.store.read(to)) !== next.files[to] && (next.files[to] !== before.files[from] || !(await renamedFrom(to, target)).has(await renameMark(from, before.files[from])))) throw fail('changed', from);
				handled.add(from); handled.add(to);
			}
			const changed = Object.keys(next.files).filter(name => name !== CARDS && !cardPart(name) && name !== SETTINGS && !settingsAsset(name) && !handled.has(name) && (next.files[name] !== before.files[name] || !equal(next.merges?.[name], before.merges?.[name])));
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
					movedOn(name);
					const mb = next.base?.[name];
					if (mb?.hash === next.files[name]) {
						pulledMediaMeta[await sha256(name)] = {hash: mb.hash, rev: mb.rev, size: mb.size, ...(mb.id ? {id: mb.id} : {})};
						hasPulledMediaMeta = true;
					}
					mediaCreates.push([name, bytes]);
				}
			}
			if (hasPulledMediaMeta || mediaCreates.length) await flushStagedBlobs();
			if (hasPulledMediaMeta) {
				await updateSyncState(folder, state => {
					if (!sameConnection(state.plain, saved)) throw fail('connection');
					return {...state, plain: {...state.plain, pulledMedia: {...state.plain.pulledMedia, ...pulledMediaMeta}}};
				}, {guard, shallowState: true});
			}
			let chunk = [], chunkBytes = 0;
			const flushFiles = async () => { if (chunk.length) await folder.createFiles(chunk.splice(0), {guard}); chunkBytes = 0; };
			for (const [path, bytes] of mediaCreates) {
				if (chunk.length && chunkBytes + bytes.byteLength > 4 * 1024 * 1024) await flushFiles();
				chunk.push({path, bytes}); chunkBytes += bytes.byteLength;
			}
			await flushFiles();
			for (const name of gone) {
				if (handled.has(name) || !await allowedBy(privacy, name)) continue;
				const actual = (await folder.read()).index, entry = actual.notes[name];
				if (!entry || entry.trashed) continue;
				movedOn(name);
				if (await sha256(await folder.store.read(name)) !== before.files[name]) throw fail('changed', name);
				const admit = async () => { await guard(); if (await sha256(await folder.store.read(name)) !== before.files[name]) throw fail('changed', name); };
				const trashed = markTrashed(actual, name, {digest: before.files[name], now: now()});
				delete trashed.notes[name].pulledFrom;
				await folder.metadata(actual, trashed, {guard: admit});
			}
			let currentIndex = noteChanged.length ? (await folder.read({readonly: true})).index : null;
			const batchCreates = [], batchCreateFolded = new Set();
			const flushBatchCreates = async () => {
				if (!batchCreates.length) return;
				await flushStagedBlobs();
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
					await inTurns(items, async turn => { currentIndex = (await folder.createPulledBatch(turn, {guard})).index; });
					for (const item of items) {
						const entry = currentIndex.notes[item.name];
						if (!entry) throw fail('taken', item.name);
						baseline.set(item.name, fields(entry)); arrivals.set(item.name, entry);
					}
				}
			};
			const unmark = async name => {
				const unmarked = structuredClone(currentIndex); unmarked.notes[name].marks = [];
				await folder.metadata(currentIndex, unmarked, {guard}); currentIndex = (await folder.read()).index;
			};
			if (noteChanged.length) await guard();
			for (const name of noteChanged) {
				if (!await allowedBy(privacy, name)) continue;
				await activeCtx.checkActive();
				const bytes = await bytesOf(next.files[name]);
				let actual = await folder.store.read(name);
				if (!bytes) throw fail('storage', name);
				let entry = currentIndex.notes[name];
				if (scanning && actual && entry && !entry.trashed && !same(actual, bytes)) continue;
				if (!same(actual, bytes) || entry?.trashed) movedOn(name);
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
					currentIndex = receipt.index; await unmark(name);
					entry = currentIndex.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry);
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
						if (pulledFrom) await flushStagedBlobs();
						const receipt = await folder.create(td.decode(bytes), name, pulledFrom ? {pulledFrom} : {}, undefined, {guard, canonical: {operation: 'notes.sync.pull'}});
						if (receipt.file !== name) throw fail('taken', name);
						currentIndex = receipt.index;
						entry = receipt.index.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry);
					} else {
						await folder.readCanonical({file: name, id: entry.id});
						if (proof?.hash === next.files[name]) await writePlainNote({folder, file: name, id: entry.id, digest: exp, text: td.decode(bytes), conflicts: proof.conflicts, guard, now});
						else await folder.save({file: name, id: entry.id, expectedDigest: exp, text: td.decode(bytes)}, {admissionGuard: guard, canonical: {operation: 'notes.sync.pull'}});
						currentIndex = (await folder.read()).index;
						if (wasTrashed && before.files[name] && currentIndex.notes[name]?.trashed) currentIndex = (await folder.metadata(currentIndex, reviveTrashed(currentIndex, name), {guard}), await folder.read()).index;
						if (wasTrashed) { await unmark(name); entry = currentIndex.notes[name]; baseline.set(name, fields(entry)); arrivals.set(name, entry); }
					}
				}
				if (proof?.hash === next.files[name] && !equal(proof, before.merges?.[name]) && same(actual, bytes)) {
					await folder.readCanonical({file: name, id: entry.id});
					await writePlainNote({folder, file: name, id: entry.id, digest: next.files[name], text: td.decode(bytes), conflicts: proof.conflicts, guard, now});
					currentIndex = (await folder.read()).index;
				}
			}
			await flushBatchCreates();
			for (const name of Object.keys(before.files).filter(name => media(name) && !plainIgnoredName(name.slice(name.lastIndexOf('/') + 1)) && !Object.hasOwn(next.files, name) && !next.excluded?.[name])) {
				deferredMedia.set(name, before.files[name]);
			}
			const heldRemoved = (await readSyncStateFrozen(folder.store)).plain?.removedMedia;
			if (heldRemoved && Object.keys(heldRemoved).length) {
				for (const path of await folder.store.list('files')) {
					const expected = heldRemoved[await sha256(path)];
					if (expected && !deferredMedia.has(path)) deferredMedia.set(path, expected);
				}
			}
			for (const [name, expected] of [...deferredMedia]) {
				if (Object.hasOwn(next.files, name) || next.excluded?.[name]) { deferredMedia.delete(name); continue; }
				if (!await allowedBy(privacy, name)) continue;
				if (await folder.removeSyncedMedia(name, expected, {guard})) deferredMedia.delete(name);
			}
			if (!scanning && (next.files[CARDS] !== before.files[CARDS] || gone.length || added.length)) await cardsApply(before, next, baseline);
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
					if (key.startsWith(ROOT + 'bytes/')) {
						const bp = blobPath(key);
						if (stagedBatchBlobs.has(bp)) return stagedBatchBlobs.get(bp).slice();
						await activeCtx.checkActive();
						return folder.store.read(bp);
					}
					const kept = await read(); if (kept?.key !== key) throw fail('changed');
					const encoded = te.encode(kept.text);
					if (lastJournalKey !== kept.key) {
						try { lastJournalParsed = readReplicaJournal(encoded); lastJournalKey = kept.key; } catch {}
					}
					return encoded;
				} catch (error) { tainted = true; throw error; }
			},
			async putMany(entries) {
				try {
					await guard();
					for (const [key, bytes] of entries) {
						const file = blobPath(key);
						const prev = stagedBatchBlobs.get(file) ?? await folder.store.read(file);
						if (prev && !same(prev, bytes)) throw fail('storage', file);
						if (!prev) { const copy = bytes.slice(); stagedBatchBlobs.set(file, copy); stagedBatchBytes += copy.byteLength; }
					}
				} catch (error) { stagedBatchBlobs.clear(); stagedBatchBytes = 0; tainted = true; throw error; }
			},
			async put(key, bytes, parsedNext = null) {
				try {
					if (key.startsWith(ROOT + 'bytes/')) {
						await activeCtx.checkActive();
						if (bytes instanceof Uint8Array && bytes.byteLength <= 256 * 1024) {
							const file = blobPath(key);
							const prev = stagedBatchBlobs.get(file) ?? await folder.store.read(file);
							if (prev && !same(prev, bytes)) throw fail('storage', file);
							if (!prev) {
								if (stagedBatchBytes + bytes.byteLength > 2 * 1024 * 1024) await flushStagedBlobs();
								const copy = bytes.slice();
								stagedBatchBlobs.set(file, copy);
								stagedBatchBytes += copy.byteLength;
							}
							return;
						}
						return enqueueBlobPut(key, bytes);
					}
					if (!/^\.rapier-sync-core\/journal\/[0-9]{16}-[0-9a-f]{64}$/.test(key)) throw fail('journal');
					const {replica: kept, full: heldFull} = await readWithState(); if ((kept?.key ?? null) !== head) throw fail('changed');
					const saved = activeCtx.saved;
					const text = td.decode(bytes);
					const next = parsedNext && typeof parsedNext === 'object' ? parsedNext : readReplicaJournal(bytes);
					const before = kept ? (kept.key === lastJournalKey && lastJournalParsed ? lastJournalParsed : readReplicaJournal(te.encode(kept.text))) : {files: {}, merges: {}};
					const makeCheckpoint = removed => state => {
						if (!sameConnection(state.plain, saved) || (state.plain.replica?.key ?? null) !== head) throw fail('connection');
						const {pulledMedia: _pm, removedMedia: _rm, ...cleanPlain} = state.plain;
						return {...state, plain: {...cleanPlain, ...(removed ? {removedMedia: removed} : {}), replica: {key, text}, syncedAt: next.syncedAt}};
					};
					const relocated = Object.entries(next.copies).flatMap(([origin, target]) => {
						const path = origin.slice(0, -65), expected = origin.slice(-64);
						return media(path) && before.files[path] === expected && next.files[path] !== expected && next.files[target] === expected &&
							!before.base?.[path] && next.base?.[path]?.hash === next.files[path] ? [{path, target, expected}] : [];
					});
					if (relocated.length) {
						await flushStagedBlobs();
						if (relocated.length !== 1) throw fail('journal');
						const notes = await Promise.all(Object.entries(next.files).filter(([name, id]) => /\.md$/i.test(name) && id !== before.files[name])
							.map(async ([file, id]) => ({file, expectedDigest: before.files[file], text: td.decode(await bytesOf(id))})));
						for (const row of notes) await folder.readCanonical({file: row.file});
						await folder.relocateSyncMedia({...relocated[0], content: next.files[relocated[0].path], bytes: await bytesOf(next.files[relocated[0].path]), notes}, {guard, checkpoint: makeCheckpoint(null)});
					} else {
						if (stagedBatchBlobs.size > FEWEST) await flushStagedBlobs();
						await project(before, next, heldFull.plain);
						const remaining = deferredMedia.size ? Object.fromEntries(await Promise.all([...deferredMedia].map(async ([name, hash]) => [await sha256(name), hash]))) : null;
						const pendingBlobs = stagedBatchBlobs.size ? new Map(stagedBatchBlobs) : null;
						await commitSyncCheckpoint(folder, pendingBlobs, makeCheckpoint(remaining), {guard, shallowState: true});
						if (pendingBlobs) {
							for (const [file, blobBytes] of pendingBlobs) {
								if (!same(await folder.store.read(file), blobBytes)) throw fail('storage', file);
								if (stagedBatchBlobs.delete(file)) stagedBatchBytes -= blobBytes.byteLength;
							}
						}
					}
					head = key; lastJournalKey = key; lastJournalParsed = next;
				} catch (error) { stagedBatchBlobs.clear(); stagedBatchBytes = 0; tainted = true; throw error; }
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
			let moved = false;
			if (!expired) for (const [file, entry] of Object.entries(notes)) if ((await renamedFrom(file, entry)).has(await renameMark(name, hash))) { moved = true; break; }
			if (!expired && !moved || await folder.store.read(name) !== null) return false;
			await guard();
			return !(await folder.read()).index.notes[name] && await folder.store.read(name) === null;
		};
		const takeBack = async name => {
			await guard();
			if (!isNoteFile(name) || !await allowedBy(privacy, name)) return false;
			const {index} = await folder.read();
			if (!index.notes[name]) return false;
			if (index.notes[name].trashed) await folder.metadata(index, reviveTrashed(index, name), {guard});
			return true;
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
		const earlier = async name => {
			const entry = (await folder.read()).index.notes[name], texts = [];
			if (!entry || entry.trashed || !entry.canonicalHistory) return texts;
			const {ledger, manifest} = parseCanonical(await folder.store.read('history/' + manifestName(entry.id)), {noteId: entry.id, now: now()});
			if (ledger.sha256 !== entry.canonicalHistory || manifest.file !== name) throw fail('changed', name);
			if (manifest.thinned.length) texts.push('');
			for (const version of manifest.versions.slice(0, -1).reverse()) try { texts.push((await materialize(manifest, version.id, path => folder.store.read('history/' + path))).text); } catch { texts.push(''); }
			return texts;
		};
		const r = await replica({disk, store: remote, now, guard, allows: name => privacy.allows(name), beforeSettled: () => observe(r, privacy, guard, {settling: true}), canRestore, canRepublish, takeBack, earlier, device: record.device, settingsInlineCap});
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
		const currentKey = ctx.saved?.replica?.key ?? null;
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
		let ticket = epoch; const since = stops;
		if (queuedHandoff && queuedHandoff.ticket === ticket && !queuedHandoff.started) {
			return queuedHandoff.promise;
		}
		const entry = {ticket, started: false, promise: null};
		const work = async () => {
			for (;;) {
				if (since === stops) ticket = epoch;
				await active(ticket);
				if (running) { await running.catch(() => {}); continue; }
				return once(async () => {
					entry.started = true;
					if (queuedHandoff === entry) queuedHandoff = null;
					await active(ticket);
					const ctx = await context(ticket); core = await ensureCore(ctx);
					try {
						await observe(core, ctx.privacy, ctx.guard, {initialGuardedState: ctx.initialState});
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
	const withSameName = status => sameName ? {...status, attention: [...status.attention, {name: '', reason: 'same_name'}]} : status;
	const result = r => {
		const status = r.status(), held = status.attention.map(({name, reason}) => ({name, why: reason}));
		if (status.state === 'waiting' && !held.length) held.push({name: '', why: 'waiting'});
		return {...withSameName(status), held: held.filter(row => !media(row.name)), media: {held: held.filter(row => media(row.name))}, cards: {held: []},
			conflicts: held.filter(row => row.why === 'conflict' && /\.md$/i.test(row.name)).length};
	};
	return Object.freeze({
		record,
		handoffLocal,
		status: () => {
			const st = core?.status() || {state: 'saved', attention: []};
			if (st.state === 'synced' && (folder.owner?.contentGeneration ?? 0) !== observedGeneration) return withSameName({...st, state: 'waiting'});
			return withSameName(st);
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
				if (cardPart(name)) name = CARDS;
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
				live.set(name, {hash: rev});
			}
			if (includeMedia) {
				const revivals = new Set(snapshot.index.assetRevivals || []), tombstoned = new Set();
				for (const [id, row] of Object.entries(snapshot.index.assetTombstones || {})) {
					if (row?.file && row.content && !revivals.has(id)) tombstoned.add(row.file.normalize('NFC').toLowerCase() + ':' + row.content);
				}
				const list = (await folder.store.list('files')).filter(path => isFilePath(path) && !plainIgnoredName(path.slice(path.lastIndexOf('/') + 1))), linked = new Set(), there = new Set(list), folders = new Set(Object.values(snapshot.index.notes).flatMap(row => row.files ? [row.files] : []));
				if (list.some(path => !inFixedFolder(path) && !journal.files?.[path])) for (const note of live.keys()) if (isMarkdownNote(note)) {
					const body = await folder.store.read(note); if (body) try { for (const path of filePaths(td.decode(body), note, path => there.has(path))) linked.add(path); } catch {}
				}
				for (const path of list) {
					const knownHash = journal.files?.[path];
					if (!knownHash && !travels(path, linked, folders) || !await allows(path)) continue;
					live.set(path, {hash: knownHash && !tombstoned.has(path.normalize('NFC').toLowerCase() + ':' + knownHash) ? knownHash : ''});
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
				if (isMarkdownNote(name)) notes++;
				else if (media(name) && isRecordingFile(name)) recordings++;
				else if (media(name) && attachmentKind(name) === 'Image') pictures++;
				else files++;
			}
			for (const name of Object.keys(journal.base || {})) {
				if (name === CARDS || cardPart(name) || name === SETTINGS || settingsAsset(name) || journal.excluded?.[name]) continue;
				if (!live.has(name) && await allows(name)) removals++;
			}
			return {notes, pictures, recordings, files, removals, bytes, total: notes + pictures + recordings + files + removals};
		},
		connect({expectedConnectionId} = {}) { return once(async ticket => {
			const expected = (await readSyncState(folder)).plain;
			if (expectedConnectionId !== undefined && (expected?.connectionId ?? null) !== expectedConnectionId) throw fail('connection');
			if (expected && !samePlace(expected, record)) throw fail('connection', '', 'this folder already syncs somewhere else. stop that sync first.');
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
		syncNow({onProgress = null} = {}) { return once(againWhenMoved(async ticket => {
			const ctx = await context(ticket, 'connect this folder first.'); core = await ensureCore(ctx);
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
					idle.files[CARDS] && !idle.base[CARDS_ABOUT] && Object.keys(idle.base).length) { await core.sync(); await ctx.guard(); }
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
				if (ctx.shutHere) throw fail('changed');
				const afterSync = core.snapshot();
				if (!afterSync.batch ? Object.keys(afterSync.pending).length > 0 : afterSync.batch.id !== priorBatchId) await handoff(core, ctx);
				await ctx.guard();
				return result(core);
			} catch (error) {
				coreSlot = null;
				throw error;
			}
		}), true); },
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
				const kept = ctx.remote.area?.(CARDS_AREA), [about, home] = kept ? await Promise.all([CARDS_ABOUT, cardHome(target.file)].map(name => kept.get(name.slice(CARDS_AREA.length + 1)))) : [];
				if (about?.bytes || home?.bytes) {
					const parsed = {...about?.bytes && JSON.parse(td.decode(about.bytes)), notes: home?.bytes ? JSON.parse(td.decode(home.bytes)).notes : {}};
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
				const path = String(choice.path || ''), ext = /\.[a-z0-9]{1,24}$/i.exec(path)?.[0] || '';
				const remoteCopy = path.slice(0, path.lastIndexOf('/')) + '/sync-' + choice.remote?.hash + ext;
				if (isFilePath(path) && await allowedBy(ctx.privacy, remoteCopy) && await folder.store.read(remoteCopy) == null) {
					const got = await ctx.remote.area('files').get(path);
					if (got?.bytes instanceof Uint8Array && got.rev === choice.remote?.rev && await sha256(got.bytes) === choice.remote?.hash) await folder.createFiles([{path: remoteCopy, bytes: got.bytes}], {guard: ctx.guard});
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
			const ctx = await context(ticket, 'connect this folder first.');
			const histGuard = async () => { if (histTicket !== historyEpoch) throw fail('cancelled'); await ctx.guard(); };
			return syncNoteHistory({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: histGuard, now, deviceLabel});
		}, false, {lowPriority: true}); },
		readNoteHistory({file} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder first.');
			return readSyncedNoteHistory({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, file});
		}); },
		restoreNoteHistoryMedia({file, text, media: mediaRows} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder first.');
			return restoreSyncedHistoryMedia({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, file, text, media: mediaRows});
		}); },
		removedNotes({limit} = {}) { return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder first.');
			return listSyncedRemovedNotes({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, now, ...(limit === undefined ? {} : {limit})});
		}); },
		restoreRemovedNote(target) { target = structuredClone(target); return once(async ticket => {
			const ctx = await context(ticket, 'connect this folder first.');
			return restoreSyncedRemovedNote({folder, store: ctx.historyRemote, rawStore: given, record, privacy: ctx.privacy, guard: ctx.guard, target});
		}); },
		lock: () => retireConnection().then(() => {}), pause: stop,
	});
}
