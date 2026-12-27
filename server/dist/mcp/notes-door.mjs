// SPDX-License-Identifier: AGPL-3.0-only
import {sha256} from '../kit/ledger/hash.mjs';
import {enforceWill, lawReason, minimalSplice} from '../agent/kernel.mjs';
import * as M from '../notes/model.mjs';
import {parseFrontMatter} from '../notes/frontmatter.mjs';
import * as L from '../notes/links.mjs';
import {sha256 as sha256Bytes} from '../notes/integrity.mjs';
import {buildSearchIndex, search, confirmSearch} from '../notes/search.mjs';
import {plainName} from '../notes/plain-store.mjs';
import {CARDS_AREA, CARDS_ABOUT, cardHome, cardPart, cardPartDocument, cardPartText} from '../notes/sync-card-parts.mjs';
import {
	HISTORY_CAPS,
	formatHistorySnapshot,
	formatRemovedSnapshot,
	parseHistorySnapshot,
	parseMediaLeaf,
	parseRemovedSnapshot,
	parseSnapshotLeaf,
	snapshotLeafName,
} from '../notes/sync-history.mjs';
import {GRANT_PROVIDERS, openGrantedStore, noteRefForFile} from './notes-grant.mjs';

const lawRefusal = (before, after, options) => {
	const law = before === after ? null : enforceWill(before, after, [minimalSplice(before, after)], options);
	return law && {refused: lawReason(law)};
};
const DAY_MS = 86_400_000;
const MAX_PRUNE_PER_CALL = 4;
const PROVIDER_LABELS = Object.freeze({
	cloudflare: 'Cloudflare',
	workspace: 'Cloudflare',
	github: 'GitHub',
	s3: 'S3',
	webdav: 'WebDAV',
	onedrive: 'OneDrive',
	drive: 'Google Drive',
	dropbox: 'Dropbox',
	icloud: 'iCloud',
});

export function grantProviderList(providers = GRANT_PROVIDERS) {
	const labels = [];
	for (const id of providers) {
		const label = PROVIDER_LABELS[id] || id;
		if (!labels.includes(label)) labels.push(label);
	}
	if (labels.length <= 1) return labels[0] || '';
	if (labels.length === 2) return labels[0] + ' and ' + labels[1];
	return labels.slice(0, -1).join(', ') + ', and ' + labels.at(-1);
}

export function notConnectedHint(providers = GRANT_PROVIDERS) {
	return [
		"The person's notes are not connected.",
		"Connecting lets any assistant find, read, and edit them, kept in the person's own storage, free.",
		'Setup is in Settings on rapier.website, then Sync, then Agent access (paired with show {target:"pair", code} or a signed-in account).',
		`Services agents can reach today: ${grantProviderList(providers)}.`,
		'This document is safe. export {document, format:"markdown"} (or html, docx, pdf) hands over a file.',
	].join('\n');
}

const REVOKED_HINT = [
	'Access to this notes library was revoked.',
	'Reconnecting is in Settings on rapier.website, then Sync, then Agent access.',
	'This document is safe. export {document, format:"markdown"} (or html, docx, pdf) hands over a file.',
].join('\n');

const encoder = new TextEncoder();
const utf8Fatal = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function decodeUtf8(bytes) {
	if (!(bytes instanceof Uint8Array)) return null;
	try { return utf8Fatal.decode(bytes); } catch { return null; }
}

function joinCardParts(parts) {
	const out = {version: 1, notes: {}, sections: {at: 0, list: []}};
	for (const [name, got] of parts) {
		let value;
		try { value = cardPartDocument(name, JSON.parse(utf8Fatal.decode(got.bytes))); } catch { continue; }
		if (value?.version !== 1) continue;
		if (name !== CARDS_ABOUT) { if (value.notes && typeof value.notes === 'object') Object.assign(out.notes, value.notes); continue; }
		const {notes: _notes, sections, ...about} = value, list = Array.isArray(sections?.list) ? sections.list.filter(s => typeof s === 'string') : [];
		Object.assign(out, about, {sections: {...sections, at: Number.isSafeInteger(sections?.at) ? sections.at : 0, list}});
	}
	return out;
}

function noteTitleText(file, text) {
	const card = M.projectCard(file, text);
	const raw = (card.title || '').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
	return raw || M.noteTitle(text) || file.replace(/\.md$/i, '');
}

function lineContext(text, start, end) {
	if (typeof text !== 'string' || !(end > start)) return '';
	const clean = s => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]+/g, '').replace(/\s+/g, ' ');
	const lineStart = text.lastIndexOf('\n', start - 1) + 1;
	const nextBreak = text.indexOf('\n', end);
	const lineEnd = nextBreak < 0 ? text.length : nextBreak;
	let before = clean(text.slice(lineStart, start).replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)*(?:\[[ xX]\]\s+)?/, '')).trimStart();
	let after = clean(text.slice(end, lineEnd)).trimEnd();
	if (before.length > 48) before = '\u2026' + before.slice(-48).replace(/^\S*\s/, '');
	if (after.length > 48) after = after.slice(0, 48).replace(/\s\S*$/, '') + '\u2026';
	return before + clean(text.slice(start, end)) + after;
}

function buildModelIndex(noteFiles, cardsDoc) {
	const sections = (cardsDoc.sections?.list || []).map(name => ({id: name, name}));
	const notes = {};
	for (const file of noteFiles) {
		const card = cardsDoc.notes?.[file] || {};
		const at = Number.isSafeInteger(card.at) ? card.at : undefined;
		notes[file] = {
			id: 'note:' + sha256(file).slice(0, 16) + ':1',
			pinned: card.pinned === true,
			colour: typeof card.colour === 'string' ? card.colour : '',
			category: typeof card.category === 'string' ? card.category : '',
			archived: card.archived === true,
			trashed: false,
			skill: card.category === 'skills',
			...(card.order ? {order: card.order} : {}),
			...(at !== undefined ? {modified: at, created: at} : {}),
			controlVersions: {pinned: 1, colour: 1, section: 1, archiveTrash: 1},
		};
	}
	return {version: 1, folderDeviceId: 'door', sections, notes};
}

function buildConnections(file, texts, refByFile) {
	const index = L.buildLinkIndex(texts);
	const links_to = [], seenOut = new Set();
	for (const link of index.out.get(file) || []) {
		const to = link.resolved?.file;
		if (!to || to === file || !texts.has(to)) continue;
		const key = to + '\0' + (link.anchor || '');
		if (seenOut.has(key)) continue;
		seenOut.add(key);
		links_to.push({
			note_ref: refByFile.get(to),
			file: to,
			title: noteTitleText(to, texts.get(to)),
			kind: link.kind,
			...(link.anchor ? {anchor: link.anchor} : {}),
		});
	}
	const linked_from = [], seenIn = new Set();
	for (const rec of index.in.get(file) || []) {
		if (!rec.from || rec.from === file || seenIn.has(rec.from) || !texts.has(rec.from)) continue;
		seenIn.add(rec.from);
		linked_from.push({
			note_ref: refByFile.get(rec.from),
			file: rec.from,
			title: noteTitleText(rec.from, texts.get(rec.from)),
			kind: rec.kind,
			context: lineContext(texts.get(rec.from), rec.start, rec.end),
		});
	}
	const title = noteTitleText(file, texts.get(file) || '');
	let mentioned_in = [];
	try {
		mentioned_in = L.unlinkedMentions(index, texts, file, {titles: [title], minLength: 3}).slice(0, 16).map(hit => ({
			note_ref: refByFile.get(hit.file),
			file: hit.file,
			title: noteTitleText(hit.file, texts.get(hit.file) || ''),
			context: lineContext(texts.get(hit.file) || '', hit.start, hit.end),
		}));
	} catch { mentioned_in = []; }
	return {links_to, linked_from, mentioned_in};
}

function prepareSyncedDocument(doc) {
	const rawText = typeof doc?.text === 'string' ? doc.text : '';
	if (!rawText.trim()) {
		return {
			refused: 'notes_text_required',
			hint: 'This document is empty, so nothing was saved to Notes. Edit the document first, or list existing notes with read {document, search:""}.',
		};
	}
	const card = M.cardSource(rawText);
	const head = M.cardHead(card.visible, card.lines);
	const rawFilename = typeof doc?.filename === 'string' ? doc.filename.trim() : '';
	const fileStem = rawFilename.replace(/\.[^.\/\\]+$/, '').trim();
	const meaningfulStem = fileStem && !/^untitled$/i.test(fileStem) ? fileStem : '';
	let body = rawText;
	let titleSeed = rawText;
	if (head.title) {
		titleSeed = head.title;
	} else if (meaningfulStem) {
		const fm = parseFrontMatter(rawText);
		if (fm.present) {
			const prefix = rawText.slice(0, rawText.length - fm.body.length);
			const rest = fm.body.replace(/^(?:\r\n|\r|\n)+/, '');
			body = prefix + fm.eol + '# ' + meaningfulStem + fm.eol + fm.eol + rest;
		} else {
			body = '# ' + meaningfulStem + '\n\n' + rawText;
		}
		titleSeed = meaningfulStem;
	}
	return {rawText, rawFilename, body, titleSeed};
}

function syncConflictHint(file, noteRef) {
	return `The note ${file} changed elsewhere since the last sync, so nothing was overwritten. Call read {document, note:${JSON.stringify(noteRef)}} to inspect it and merge with edit {document, note:${JSON.stringify(noteRef)}, revision, changes}, or save a separate copy with open {document, note:"new", title, text}.`;
}

async function writeSnapshotFile(area, leaf, snapBytes, parseFn, expectedFile, expectedDigest, signal) {
	try {
		const res = await area.put(leaf, snapBytes, {ifAbsent: true});
		return {ok: true, rev: res?.rev || null};
	} catch (error) {
		if (error?.name === 'AbortError' || signal?.aborted || error?.code === 'auth' || error?.code === 'permission') throw error;
		if (['conflict', 'server', 'unconfirmed', 'network'].includes(error?.code)) {
			try {
				const existing = await area.get(leaf);
				const parsed = existing ? await parseFn(existing.bytes) : null;
				if (parsed && parsed.file === expectedFile && parsed.sha256 === expectedDigest) {
					return {ok: true, rev: existing.rev || null};
				}
			} catch {}
		}
		return {ok: false};
	}
}

async function pruneHistoryArea(area, snaps, mediaRows, now, keptLeaf) {
	const minTime = now - HISTORY_CAPS.noteDailyDays * DAY_MS;
	const recentCutoff = now - HISTORY_CAPS.noteAllDays * DAY_MS;
	const byNote = new Map();
	for (const row of snaps) {
		const list = byNote.get(row.fileHash12) || [];
		list.push(row);
		byNote.set(row.fileHash12, list);
	}
	const surviving = [], victims = [];
	for (const rows of byNote.values()) {
		rows.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
		const seen = new Set(), recent = [], olderByDay = new Map();
		for (const row of rows) {
			if (seen.has(row.contentHash12) || row.at < minTime) {
				victims.push(row);
				continue;
			}
			seen.add(row.contentHash12);
			if (row.at >= recentCutoff) {
				if (recent.length < HISTORY_CAPS.noteRecentMax) recent.push(row);
				else victims.push(row);
			} else {
				const day = new Date(row.at).toISOString().slice(0, 10);
				if (!olderByDay.has(day)) olderByDay.set(day, row);
				else victims.push(row);
			}
		}
		const merged = [...recent, ...olderByDay.values()].sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
		let keptCount = 0, keptBytes = 0;
		for (const row of merged) {
			const sz = Number.isSafeInteger(row.size) && row.size >= 0 ? row.size : 0;
			if (keptCount >= HISTORY_CAPS.noteMaxVersions || (keptCount > 0 && keptBytes + sz > HISTORY_CAPS.noteMaxBytes)) {
				victims.push(row);
			} else {
				surviving.push({...row, isNewestForNote: keptCount === 0});
				keptCount++;
				keptBytes += sz;
			}
		}
	}
	let totalFiles = surviving.length + mediaRows.length;
	let totalBytes = surviving.reduce((s, r) => s + (r.size || 0), 0) + mediaRows.reduce((s, r) => s + (r.size || 0), 0);
	if (totalFiles > HISTORY_CAPS.totalMaxFiles || totalBytes > HISTORY_CAPS.totalMaxBytes) {
		const evictOrder = [
			...surviving.filter(r => !r.isNewestForNote).sort((a, b) => a.at - b.at),
			...surviving.filter(r => r.isNewestForNote).sort((a, b) => a.at - b.at),
		];
		for (const row of evictOrder) {
			if (totalFiles <= HISTORY_CAPS.totalMaxFiles && totalBytes <= HISTORY_CAPS.totalMaxBytes) break;
			if (row.name === keptLeaf) continue;
			victims.push(row);
			totalFiles--;
			totalBytes -= row.size || 0;
		}
	}
	let removed = 0;
	for (const row of victims) {
		if (removed >= MAX_PRUNE_PER_CALL) break;
		if (!row.rev || row.name === keptLeaf) continue;
		await area.remove(row.name, {ifRev: row.rev}).catch(() => {});
		removed++;
	}
}

async function pruneRemovedArea(area, snaps, now, keptLeaf) {
	const cutoff = now - HISTORY_CAPS.removedDays * DAY_MS;
	snaps.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
	const seen = new Set(), victims = [];
	let keptCount = 0, keptBytes = 0;
	for (const row of snaps) {
		const pair = row.fileHash12 + ':' + row.contentHash12;
		const sz = Number.isSafeInteger(row.size) && row.size >= 0 ? row.size : 0;
		const expired = row.at < cutoff;
		const dup = seen.has(pair);
		const overCap = keptCount >= HISTORY_CAPS.removedMaxNotes || (keptCount > 0 && keptBytes + sz > HISTORY_CAPS.removedMaxBytes);
		if (expired || dup || overCap) {
			victims.push(row);
		} else {
			seen.add(pair);
			keptCount++;
			keptBytes += sz;
		}
	}
	let removed = 0;
	for (const row of victims) {
		if (removed >= MAX_PRUNE_PER_CALL) break;
		if (!row.rev || row.name === keptLeaf) continue;
		await area.remove(row.name, {ifRev: row.rev}).catch(() => {});
		removed++;
	}
}

async function historyRefusal(session, file, rev) {
	const now = await session.store.get(file).catch(() => undefined);
	if (now === null) return {refused: 'notes_target_missing'};
	return {refused: now && now.rev !== rev ? 'notes_changed' : 'notes_history_unavailable'};
}

const unanswered = new WeakSet();
async function sent(write, landed = false) {
	try { return await write; }
	catch (error) {
		if (landed || error?.unconfirmed === true || ['server', 'unconfirmed', 'upload_unconfirmed'].includes(error?.code)) unanswered.add(error);
		throw error;
	}
}

async function saveHistorySnapshot(session, file, beforeBytes, {device = '', reason = 'save', historyRows = null, signal} = {}) {
	if (typeof session.store?.area !== 'function' || !(beforeBytes instanceof Uint8Array)) return {ok: false};
	const now = Date.now();
	const digest = await sha256Bytes(beforeBytes);
	const fileHash12 = (await sha256Bytes(file)).slice(0, 12);
	const contentHash12 = digest.slice(0, 12);
	const snaps = [], mediaRows = [];
	if (Array.isArray(historyRows)) {
		for (const row of historyRows) {
			if (parseMediaLeaf(row.name)) { mediaRows.push(row); continue; }
			const parsed = parseSnapshotLeaf(row.name);
			if (parsed) snaps.push({...row, ...parsed});
		}
		const minTime = now - HISTORY_CAPS.noteDailyDays * DAY_MS;
		if (snaps.some(row => row.fileHash12 === fileHash12 && row.contentHash12 === contentHash12 && row.at >= minTime)) {
			return {ok: true};
		}
	}
	const snapBytes = await formatHistorySnapshot({file, at: now, device, reason, bytes: beforeBytes, media: []});
	if (snapBytes.byteLength > HISTORY_CAPS.totalMaxBytes) return {ok: false};
	const leaf = await snapshotLeafName(file, now, digest);
	const historyArea = session.store.area('.rapier/history');
	const written = await writeSnapshotFile(historyArea, leaf, snapBytes, parseHistorySnapshot, file, digest, signal);
	if (!written.ok) return {ok: false};
	if (Array.isArray(historyRows)) {
		snaps.push({name: leaf, rev: written.rev, size: snapBytes.byteLength, fileHash12, at: now, contentHash12});
		await pruneHistoryArea(historyArea, snaps, mediaRows, now, leaf);
	}
	return {ok: true, leaf};
}

async function saveRemovedSnapshot(session, file, beforeBytes, {device = '', removedRows = null, signal} = {}) {
	if (typeof session.store?.area !== 'function' || !(beforeBytes instanceof Uint8Array)) return {ok: false};
	const now = Date.now();
	const digest = await sha256Bytes(beforeBytes);
	const fileHash12 = (await sha256Bytes(file)).slice(0, 12);
	const contentHash12 = digest.slice(0, 12);
	const text = decodeUtf8(beforeBytes);
	const title = text !== null ? noteTitleText(file, text) : file.replace(/\.md$/i, '');
	const snapBytes = await formatRemovedSnapshot({file, title, at: now, device, bytes: beforeBytes, media: []});
	if (snapBytes.byteLength > HISTORY_CAPS.totalMaxBytes) return {ok: false};
	const leaf = await snapshotLeafName(file, now, digest);
	const removedArea = session.store.area('.rapier/removed');
	const written = await writeSnapshotFile(removedArea, leaf, snapBytes, parseRemovedSnapshot, file, digest, signal);
	if (!written.ok) return {ok: false};
	if (Array.isArray(removedRows)) {
		const snaps = [];
		for (const row of removedRows) {
			const parsed = parseSnapshotLeaf(row.name);
			if (parsed) snaps.push({...row, ...parsed});
		}
		snaps.push({name: leaf, rev: written.rev, size: snapBytes.byteLength, fileHash12, at: now, contentHash12});
		await pruneRemovedArea(removedArea, snaps, now, leaf);
	}
	return {ok: true, leaf};
}

export function createDoorNotesHost({env, grantId, hadGrant = false, readReceipts = new Map(), undoLog = [], nextSeq = () => 0, syncedNote = null, onSyncedNote = null}) {
	let scoped = null;
	const ungranted = (revoked = hadGrant) => ({
		availability: 'unavailable',
		reason: revoked ? 'notes_grant_revoked' : 'notes_not_configured',
		hint: revoked ? REVOKED_HINT : notConnectedHint(),
		notes: [],
	});

	async function withStore(signal, fn) {
		if (!grantId) return ungranted(hadGrant);
		let opened = scoped?.session || null;
		const ownSession = !opened;
		if (!opened) {
			opened = await openGrantedStore(env, grantId, {signal});
			if (!opened.available) {
				if (opened.revoked) {
					readReceipts.clear();
					undoLog.length = 0;
					return ungranted(true);
				}
				return {availability: 'unavailable', reason: opened.reason || 'notes_store_unreachable', hint: opened.hint || 'Notes storage is unavailable right now.', notes: []};
			}
			if (scoped) scoped.session = opened;
		}
		try {
			return await fn(opened);
		} catch (error) {
			if (error?.name === 'AbortError' || signal?.aborted) return {refused: 'cancelled'};
			if (unanswered.has(error)) {
				if (scoped) { scoped.files.clear(); scoped.catalog = null; }
				return {outcome: 'uncertain'};
			}
			if (error?.code === 'notes_library_too_large')
				return {availability: 'unavailable', reason: 'notes_library_too_large', hint: 'This synced library has more notes than the free server can scan in one request. Read or edit a note by its exact filename.', notes: []};
			if (error?.code === 'conflict') return {refused: 'notes_changed'};
			if (error?.code === 'auth' || error?.code === 'permission')
				return {availability: 'unavailable', reason: 'notes_sync_sign_in_required', hint: 'Storage refused access. Check Sync in Notes and grant the library again.', notes: []};
			if (error?.code === 'connection' || error?.code === 'authority')
				return {availability: 'unavailable', reason: 'notes_destination_changed', hint: 'The synced folder marker changed. Check Sync in Notes.', notes: []};
			return {refused: 'notes_store_unreachable'};
		} finally {
			if (ownSession && !scoped) opened.store?.pause?.();
		}
	}

	async function listStore(store) {
		await store.beginPoll?.();
		try { return await store.list(); }
		finally { store.endPoll?.(); }
	}

	async function listStoreAreas(store, {withCards = false, withHistory = false, withRemoved = false} = {}) {
		await store.beginPoll?.();
		try {
			const [listed, cardRows, historyRows, removedRows] = await Promise.all([
				store.list(),
				withCards && typeof store.area === 'function' ? store.area(CARDS_AREA).list() : [],
				withHistory && typeof store.area === 'function' ? store.area('.rapier/history').list().catch(() => []) : Promise.resolve(null),
				withRemoved && typeof store.area === 'function' ? store.area('.rapier/removed').list().catch(() => []) : Promise.resolve(null),
			]);
			return {listed, cardRows, historyRows, removedRows};
		} finally {
			store.endPoll?.();
		}
	}

	async function loadCatalog(session, {needCards = true, computeRefs = true, withHistory = false, withRemoved = false} = {}) {
		if (scoped?.catalog) {
			const c = scoped.catalog;
			const okCards = !needCards || c.hasLoadedCards;
			const okRefs = !computeRefs || c.hasComputedRefs;
			const okHist = !withHistory || Array.isArray(c.historyRows);
			const okRem = !withRemoved || Array.isArray(c.removedRows);
			if (okCards && okRefs && okHist && okRem) return c;
		}
		const wantHistory = withHistory || Boolean(scoped);
		const wantRemoved = withRemoved || Boolean(scoped);
		const {listed, cardRows, historyRows, removedRows} = await listStoreAreas(session.store, {withCards: needCards && session.cards, withHistory: wantHistory, withRemoved: wantRemoved});
		const noteRows = new Map(listed.filter(row => M.isNoteFile(row.name)).map(row => [row.name, row]));
		const refByFile = new Map(), fileByRef = new Map();
		if (computeRefs) {
			for (const file of noteRows.keys()) {
				const ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, file);
				refByFile.set(file, ref);
				fileByRef.set(ref, file);
			}
		}
		const names = cardRows.map(row => CARDS_AREA + '/' + row.name).filter(cardPart), cardParts = new Map();
		const catalog = {noteRows, cardParts, cardFiles: names.length, refByFile, fileByRef, historyRows, removedRows, hasLoadedCards: needCards, hasComputedRefs: computeRefs,
			async readCards(files, limit = Infinity) {
				const homes = files && new Set([...files].map(cardHome));
				const next = names.filter(name => !cardParts.has(name) && (name === CARDS_ABOUT || !homes || homes.has(name))).slice(0, limit);
				if (!next.length && catalog.index) return;
				for (const [name, got] of await Promise.all(next.map(async name => [name, await session.store.area(CARDS_AREA).get(name.slice(CARDS_AREA.length + 1))]))) if (got) cardParts.set(name, got);
				catalog.cardsDoc = joinCardParts(cardParts);
				catalog.index = buildModelIndex([...noteRows.keys()], catalog.cardsDoc);
			},
			knows: file => !names.includes(cardHome(file)) || cardParts.has(cardHome(file)),
		};
		if (needCards) await catalog.readCards([]);
		if (scoped) scoped.catalog = catalog;
		return catalog;
	}

	async function readNoteRaw(store, file) {
		if (scoped?.files.has(file)) return scoped.files.get(file);
		const got = await store.get(file);
		if (scoped && got) scoped.files.set(file, got);
		return got;
	}

	async function findFileByRef(session, noteRows, wantedRef) {
		for (const file of noteRows.keys()) {
			const ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, file);
			if (ref === wantedRef) return file;
		}
		return null;
	}

	const MAX_DOOR_NOTES_FETCHES = 36, MAX_DOOR_FETCHES = 44;
	const SEARCH_BATCH = 30;

	async function loadAllTexts(store, noteRows) {
		if (noteRows.size > MAX_DOOR_NOTES_FETCHES) {
			throw Object.assign(new Error('Library exceeds free-tier subrequest budget'), {code: 'notes_library_too_large'});
		}
		const entries = await Promise.all([...noteRows.keys()].map(async file => {
			const got = await store.get(file);
			const text = got ? decodeUtf8(got.bytes) : null;
			return [file, text, got?.rev || null];
		}));
		const texts = new Map(), revs = new Map();
		for (const [file, text, rev] of entries) {
			if (text !== null) { texts.set(file, text); revs.set(file, rev); }
		}
		return {texts, revs};
	}

	async function resolveSelector(selector, catalog, store, preloadedTexts = null) {
		const found = await findSelected(selector, catalog, store, preloadedTexts);
		if (found && catalog.hasLoadedCards) await catalog.readCards([found.file]);
		return found;
	}

	async function findSelected(selector, catalog, store, preloadedTexts = null) {
		const raw = String(selector || '').trim();
		if (!raw) return null;
		if (catalog.fileByRef.has(raw)) {
			const file = catalog.fileByRef.get(raw);
			return {file, note_ref: raw, exactRef: true};
		}
		if (catalog.noteRows.has(raw)) {
			return {file: raw, note_ref: catalog.refByFile.get(raw), exactRef: false};
		}
		if (/^note_[0-9a-f]{24}$/.test(raw)) return null;
		const {texts, revs} = preloadedTexts || await loadAllTexts(store, catalog.noteRows);
		const linkIndex = L.buildLinkIndex(texts);
		const files = new Set(texts.keys());
		const candidate = raw.startsWith('[[') ? raw : '[[' + raw.replace(/[\[\]\r\n]/g, '') + ']]';
		const scanned = L.scanLinks(candidate)[0];
		const resolved = scanned ? L.resolveLink(scanned, {from: '', files, aliases: linkIndex.aliases}) : null;
		if (resolved?.file && texts.has(resolved.file)) {
			return {file: resolved.file, note_ref: catalog.refByFile.get(resolved.file), exactRef: false, texts, revs};
		}
		const bare = (scanned?.dest || raw.replace(/^\[\[|\]\]$/g, '')).split('#')[0].split('|')[0].trim().normalize('NFC').toLowerCase();
		if (bare) {
			const titleHits = [...texts.entries()].filter(([f, body]) => noteTitleText(f, body).normalize('NFC').toLowerCase() === bare);
			if (titleHits.length === 1) {
				const [file] = titleHits[0];
				return {file, note_ref: catalog.refByFile.get(file), exactRef: false, texts, revs};
			}
		}
		return null;
	}

	function makeAct({id, documentId, operation, by, turn_id, label, reverses}) {
		const seq = nextSeq();
		return {
			id,
			document_id: documentId,
			base_revision: seq,
			revision: seq + 1,
			author: {kind: 'agent', ...(by ? {name: String(by).slice(0, 120)} : {})},
			at: new Date().toISOString(),
			operation,
			...(turn_id ? {turn_id: String(turn_id).slice(0, 160)} : {}),
			...(label !== undefined ? {label: String(label).slice(0, 120)} : {}),
			...(reverses ? {reverses} : {}),
		};
	}

	function recordUndo(entry) {
		undoLog.push(entry);
		while (undoLog.length > 16) undoLog.shift();
	}

	async function writeCards(session, catalog, file, change, landed) {
		const area = session.store.area(CARDS_AREA);
		for (const name of [cardHome(file), CARDS_ABOUT]) {
			const mine = document => cardPartText(name, name === CARDS_ABOUT ? document : {notes: Object.fromEntries(Object.entries(document.notes).filter(([note]) => cardHome(note) === name))});
			const leaf = name.slice(CARDS_AREA.length + 1);
			for (let attempt = 0; ; attempt++) {
				const text = mine(change(catalog.cardsDoc)), was = catalog.cardParts.get(name);
				if (text === mine(catalog.cardsDoc)) break;
				const bytes = encoder.encode(text);
				try {
					const put = await area.put(leaf, bytes, was ? {ifRev: was.rev} : {ifAbsent: true});
					catalog.cardParts.set(name, {bytes, rev: put.rev});
					break;
				} catch (error) {
					if (!landed || error?.code !== 'conflict' || attempt === 3) throw error;
					const got = await area.get(leaf);
					if (got) catalog.cardParts.set(name, got); else catalog.cardParts.delete(name);
					catalog.cardsDoc = joinCardParts(catalog.cardParts);
				}
			}
		}
		catalog.cardsDoc = change(catalog.cardsDoc);
	}

	const host = {
		notesReadReceipts: readReceipts,

		async withNotesSession(fn) {
			if (scoped) return fn();
			const state = {session: null, catalog: null, files: new Map()};
			scoped = state;
			try { return await fn(); }
			finally {
				scoped = null;
				state.session?.store?.pause?.();
			}
		},

		async notesFind(request = {}) {
			return withStore(request.signal, async session => {
				const {query = '', from} = request;
				const catalog = await loadCatalog(session);
				if (!query) await catalog.readCards(null);
				if (!query && (catalog.noteRows.size > MAX_DOOR_NOTES_FETCHES || catalog.noteRows.size + catalog.cardFiles > MAX_DOOR_FETCHES)) {
					return [...catalog.noteRows.keys()].map(file => {
						const entry = catalog.index.notes[file] || {};
						return {
							file,
							note_ref: catalog.refByFile.get(file),
							title: noteTitleText(file, ''),
							section: M.sectionOf(entry, catalog.index.sections),
							skill: entry.skill === true,
							...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
						};
					});
				}
				let batch = null, rest = null;
				if (query && catalog.noteRows.size > MAX_DOOR_NOTES_FETCHES) {
					rest = [...catalog.noteRows.keys()].sort().filter(file => !from || file > from);
					batch = new Map(rest.slice(0, SEARCH_BATCH).map(file => [file, catalog.noteRows.get(file)]));
				}
				const {texts} = await loadAllTexts(session.store, batch || catalog.noteRows);
				let matchedFiles = null;
				if (query) {
					const built = buildSearchIndex(texts, catalog.index);
					const found = confirmSearch(search(built, query, {limit: Math.max(1, texts.size)}), texts);
					if (found.confirm.length) return {refused: 'notes_search_incomplete'};
					matchedFiles = new Set(found.results.map(r => r.file));
					await catalog.readCards(matchedFiles, MAX_DOOR_FETCHES - texts.size);
				}
				const rows = [];
				for (const [file, text] of texts.entries()) {
					if (matchedFiles && !matchedFiles.has(file)) continue;
					const entry = catalog.index.notes[file] || {};
					const card = M.projectCard(file, text);
					rows.push({
						file,
						note_ref: catalog.refByFile.get(file),
						title: card.title || noteTitleText(file, text),
						...(catalog.knows(file) ? {section: M.sectionOf(entry, catalog.index.sections), skill: entry.skill === true} : {}),
						...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
					});
				}
				if (!batch) return rows;
				return {rows, next: rest.length > batch.size ? [...batch.keys()].at(-1) : null,
					searched: catalog.noteRows.size - rest.length + batch.size, total: catalog.noteRows.size};
			});
		},

		async notesRead(request = {}) {
			return withStore(request.signal, async session => {
				const {note_ref, version, connections: wantConnections = true} = request;
				const catalog = await loadCatalog(session);
				const target = await resolveSelector(note_ref, catalog, session.store);
				if (!target) return null;
				let allTexts = target.texts || null;
				let text = allTexts ? allTexts.get(target.file) : undefined;
				const canScanAll = catalog.noteRows.size <= MAX_DOOR_NOTES_FETCHES;
				if (text === undefined) {
					if (version === undefined && wantConnections !== false && canScanAll) {
						allTexts = (await loadAllTexts(session.store, catalog.noteRows)).texts;
						text = allTexts.get(target.file);
					} else {
						const got = await readNoteRaw(session.store, target.file);
						text = got ? decodeUtf8(got.bytes) : null;
					}
				}
				if (typeof text !== 'string') return null;
				if (version !== undefined) {
					if (version !== 1) return null;
					return {file: target.file, note_ref: target.note_ref, resolved: !target.exactRef, text, version: 1};
				}
				const entry = catalog.index.notes[target.file] || {};
				const controls = {...M.noteControlsSnapshot(catalog.index, target.file, text), ownerEpoch: 1};
				if (wantConnections === false) {
					return {
						file: target.file,
						note_ref: target.note_ref,
						resolved: !target.exactRef,
						text,
						controls,
						section: M.sectionOf(entry, catalog.index.sections),
						...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
					};
				}
				if (!canScanAll) {
					return {
						file: target.file,
						note_ref: target.note_ref,
						resolved: !target.exactRef,
						text,
						controls,
						section: M.sectionOf(entry, catalog.index.sections),
						...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
					};
				}
				if (!allTexts) allTexts = (await loadAllTexts(session.store, catalog.noteRows)).texts;
				const connections = buildConnections(target.file, allTexts, catalog.refByFile);
				return {
					file: target.file,
					note_ref: target.note_ref,
					resolved: !target.exactRef,
					text,
					controls,
					connections,
					section: M.sectionOf(entry, catalog.index.sections),
					...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
				};
			});
		},

		async notesHistory(request = {}) {
			return withStore(request.signal, async session => {
				const catalog = await loadCatalog(session);
				const target = await resolveSelector(request.note_ref, catalog, session.store);
				if (!target) return {refused: 'notes_reference_invalid'};
				const got = await session.store.get(target.file);
				const text = got ? decodeUtf8(got.bytes) : null;
				if (text === null) return {refused: 'notes_target_missing'};
				const entry = catalog.index.notes[target.file] || {};
				const time = Number.isSafeInteger(entry.modified) ? entry.modified : Date.now();
				return {
					file: target.file,
					note_ref: target.note_ref,
					resolved: !target.exactRef,
					found: true,
					versions: [{version: 1, time, reason: 'synced', size: got.bytes.byteLength, current: true}],
				};
			});
		},

		async notesOpen(request = {}) {
			return withStore(request.signal, async session => {
				const catalog = await loadCatalog(session);
				const target = await resolveSelector(request.note_ref, catalog, session.store);
				if (!target) return {refused: 'notes_reference_invalid'};
				return {
					opened: true,
					presented: false,
					note_ref: target.note_ref,
					resolved: !target.exactRef,
					file: target.file,
					document_binding: {kind: 'note', note_ref: target.note_ref},
					document_access: 'available',
				};
			});
		},

		async notesWrite(request = {}) {
			const {text, title = '', target, base, by, turn_id, label, author} = request;
			if (typeof text !== 'string' || !target || !['create', 'note'].includes(target.kind)) return {refused: 'notes_write_invalid'};
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			return withStore(request.signal, async session => {
				const catalog = await loadCatalog(session, {withHistory: target.kind === 'note'});
				if (target.kind === 'create') {
					const body = title && !/^#\s/.test(text) ? '# ' + title + '\n\n' + text : text;
					{ const law = lawRefusal('', body); if (law) return law; }
					const existing = [...catalog.noteRows.keys()];
					let file = M.noteFileName(title || body, existing);
					plainName(file);
					const bytes = encoder.encode(body);
					try {
						await sent(session.store.put(file, bytes, {ifAbsent: true}));
					} catch (error) {
						if (error?.code !== 'conflict') throw error;
						const refreshed = await listStore(session.store);
						file = M.noteFileName(title || body, refreshed.map(r => r.name));
						plainName(file);
						await sent(session.store.put(file, bytes, {ifAbsent: true}));
					}
					const note_ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, file);
					const actId = 'notes-source:' + note_ref + ':' + crypto.randomUUID();
					const act = makeAct({id: actId, documentId: note_ref, operation: 'notes.write', by, turn_id, label});
					const createdIndex = buildModelIndex([...existing, file], catalog.cardsDoc);
					const controls = {...M.noteControlsSnapshot(createdIndex, file, body), ownerEpoch: 1};
					return {file, note_ref, applied: true, original_changed: false, created: true, saved: body, controls, act};
				}

				const resolved = await resolveSelector(target.note_ref, catalog, session.store);
				if (!resolved) return {refused: 'notes_target_missing'};
				if (!base) return {refused: 'notes_not_read'};
				const current = await readNoteRaw(session.store, resolved.file);
				if (!current) return {refused: 'notes_target_missing'};
				const beforeText = decodeUtf8(current.bytes);
				if (beforeText === null) return {refused: 'notes_target_missing'};
				if (sha256(beforeText) !== base) return {refused: 'notes_changed'};
				{ const law = lawRefusal(beforeText, text); if (law) return law; }
				const changed = text !== beforeText;
				if (changed) {
					const snap = await saveHistorySnapshot(session, resolved.file, current.bytes, {device: by, historyRows: catalog.historyRows, signal: request.signal});
					if (!snap.ok) return historyRefusal(session, resolved.file, current.rev);
					const nextBytes = encoder.encode(text);
					const putRes = await sent(session.store.put(resolved.file, nextBytes, {ifRev: current.rev}));
					if (scoped) {
						if (putRes?.rev) scoped.files.set(resolved.file, {bytes: nextBytes, rev: putRes.rev});
						else scoped.files.delete(resolved.file);
					}
				}
				const actId = 'notes-source:' + resolved.note_ref + ':' + crypto.randomUUID();
				const act = makeAct({id: actId, documentId: resolved.note_ref, operation: 'notes.write', by, turn_id, label});
				if (changed) {
					recordUndo({kind: 'source', actId, turnId: turn_id ? String(turn_id).slice(0, 160) : undefined, grantId: session.grantId, authorId: author.id, file: resolved.file, note_ref: resolved.note_ref, beforeText, afterDigest: sha256(text)});
				}
				const controls = {...M.noteControlsSnapshot(catalog.index, resolved.file, text), ownerEpoch: 1};
				return {file: resolved.file, note_ref: resolved.note_ref, applied: true, original_changed: changed, created: false, saved: text, controls, act};
			});
		},

		async notesSourceUndo(request = {}) {
			const {act, author, turn_id, label} = request;
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			const entry = [...undoLog].reverse().find(row => row.kind === 'source' && row.actId === act && row.grantId === grantId);
			if (!entry) return {refused: 'notes_act_unavailable'};
			if (entry.authorId !== author.id) return {refused: 'notes_act_not_owned'};
			return withStore(request.signal, async session => {
				const current = await session.store.get(entry.file);
				if (!current) return {refused: 'notes_target_missing'};
				const currentText = decodeUtf8(current.bytes);
				if (currentText === null || sha256(currentText) !== entry.afterDigest) return {refused: 'notes_changed'};
				{ const law = lawRefusal(currentText, entry.beforeText); if (law) return law; }
				const applied = entry.beforeText !== currentText;
				if (applied) {
					const snap = await saveHistorySnapshot(session, entry.file, current.bytes, {device: request.by, signal: request.signal});
					if (!snap.ok) return historyRefusal(session, entry.file, current.rev);
					await sent(session.store.put(entry.file, encoder.encode(entry.beforeText), {ifRev: current.rev}));
				}
				const undoActId = 'notes-source:' + entry.note_ref + ':' + crypto.randomUUID();
				const receiptAct = makeAct({id: undoActId, documentId: entry.note_ref, operation: 'notes.undo', turn_id, label, reverses: [entry.actId]});
				const idx = undoLog.indexOf(entry);
				if (idx >= 0) undoLog.splice(idx, 1);
				return {file: entry.file, note_ref: entry.note_ref, revision: sha256(entry.beforeText), applied, act: receiptAct};
			});
		},

		async notesTurnUndo(request = {}) {
			const {author, turn_id} = request, turn = typeof turn_id === 'string' ? turn_id.slice(0, 160) : '';
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			const rows = undoLog.filter(row => row.turnId && row.turnId === turn && row.grantId === grantId).reverse();
			if (!rows.length) return {none: true};
			if (rows.some(row => row.authorId !== author.id)) return {refused: 'notes_act_not_owned'};
			const stale = await withStore(request.signal, async session => {
				for (const row of rows) {
					const current = await session.store.get(row.file);
					const text = current ? decodeUtf8(current.bytes) : null;
					if (text === null || sha256(text) !== row.afterDigest) return current ? 'notes_changed' : 'notes_target_missing';
				}
				return null;
			});
			if (stale) return {refused: stale, undone: 0};
			let last = null, undone = 0;
			for (const row of rows) {
				const next = await (row.kind === 'controls' ? host.notesUndo : host.notesSourceUndo)({...request, act: row.actId});
				if (next?.refused || next?.outcome) return {...next, undone};
				last = next; undone++;
			}
			return {...last, undone};
		},

		async notesSet(request = {}) {
			if (!grantId) return ungranted(hadGrant);
			const {note_ref, expected, author, turn_id, label} = request;
			const fields = Object.fromEntries(M.NOTE_CONTROL_FIELDS.filter(key => Object.hasOwn(request, key)).map(key => [key, request[key]]));
			if (Object.hasOwn(fields, 'reminder')) return {refused: 'notes_reminder_app_only'};
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			if (!expected?.source) return {refused: 'notes_read_required'};
			return withStore(request.signal, async session => {
				const catalog = await loadCatalog(session, {withHistory: !fields.trashed, withRemoved: fields.trashed === true});
				const resolved = await resolveSelector(note_ref, catalog, session.store);
				if (!resolved) return {refused: 'notes_reference_invalid'};
				const current = await readNoteRaw(session.store, resolved.file);
				if (!current) return {refused: 'notes_target_missing'};
				const beforeText = decodeUtf8(current.bytes);
				if (beforeText === null) return {refused: 'notes_target_missing'};
				if (sha256(beforeText) !== expected.source) return {refused: 'notes_changed'};
				const beforeSnap = M.noteControlsSnapshot(catalog.index, resolved.file, beforeText);
				let updated;
				try { updated = M.setNoteControls(catalog.index, resolved.file, fields, {text: beforeText, app: false}); }
				catch (error) { return {refused: error?.code || 'notes_fields_invalid'}; }
				const nextText = updated.text;
				{ const law = lawRefusal(beforeText, nextText); if (law) return law; }
				const nextEntry = updated.index.notes[resolved.file];
				if (!session.cards && ['pinned', 'colour', 'section', 'archived'].some(k => Object.hasOwn(fields, k)))
					return {refused: 'notes_controls_unavailable'};
				if (nextEntry.trashed) {
					const snap = await saveRemovedSnapshot(session, resolved.file, current.bytes, {device: request.by, removedRows: catalog.removedRows, signal: request.signal});
					if (!snap.ok) return historyRefusal(session, resolved.file, current.rev);
					await sent(session.store.remove(resolved.file, {ifRev: current.rev}));
					if (scoped) { scoped.files.delete(resolved.file); scoped.catalog = null; }
					if (session.cards && catalog.cardsDoc.notes[resolved.file]) {
						await sent(writeCards(session, catalog, resolved.file, document => {
							const notes = {...document.notes};
							delete notes[resolved.file];
							return {...document, notes};
						}, true), true);
					}
				} else {
					if (nextText !== beforeText) {
						const snap = await saveHistorySnapshot(session, resolved.file, current.bytes, {device: request.by, historyRows: catalog.historyRows, signal: request.signal});
						if (!snap.ok) return historyRefusal(session, resolved.file, current.rev);
						const nextBytes = encoder.encode(nextText);
						const putRes = await sent(session.store.put(resolved.file, nextBytes, {ifRev: current.rev}));
						if (scoped) {
							if (putRes?.rev) scoped.files.set(resolved.file, {bytes: nextBytes, rev: putRes.rev});
							else scoped.files.delete(resolved.file);
						}
					}
					if (session.cards && ['pinned', 'colour', 'section', 'archived'].some(k => Object.hasOwn(fields, k))) {
						const now = Date.now(), seen = catalog.cardsDoc;
						const nextSectionNames = updated.index.sections.map(s => s.name);
						await sent(writeCards(session, catalog, resolved.file, document => {
							const prior = document.notes[resolved.file] || {};
							const chosen = document === seen || !document.notes[resolved.file]
								? {pinned: nextEntry.pinned === true, colour: nextEntry.colour || '', category: nextEntry.category || '', archived: nextEntry.archived === true}
								: {
									...(Object.hasOwn(fields, 'pinned') ? {pinned: nextEntry.pinned === true} : {}),
									...(Object.hasOwn(fields, 'colour') ? {colour: nextEntry.colour || ''} : {}),
									...(Object.hasOwn(fields, 'section') ? {category: nextEntry.category || ''} : {}),
									...(Object.hasOwn(fields, 'archived') ? {archived: nextEntry.archived === true} : {}),
								};
							const held = document.sections.list;
							const list = document === seen ? nextSectionNames : [...held, ...nextSectionNames.filter(name => name === nextEntry.category && !held.includes(name))];
							return {
								...document,
								notes: {...document.notes, [resolved.file]: {...prior, at: now, ...chosen}},
								sections: {...document.sections, list, at: JSON.stringify(list) !== JSON.stringify(held) ? now : document.sections.at},
							};
						}, nextText !== beforeText), nextText !== beforeText);
					}
				}
				const afterSnap = {...M.noteControlsSnapshot(updated.index, resolved.file, nextText), ownerEpoch: 1};
				const changed = {}, previous = {};
				for (const key of Object.keys(fields)) {
					previous[key] = beforeSnap.values[key];
					changed[key] = afterSnap.values[key];
				}
				const actId = 'notes-controls:' + afterSnap.id + ':' + crypto.randomUUID();
				const act = makeAct({id: actId, documentId: resolved.note_ref, operation: 'notes.set', turn_id, label});
				if (!nextEntry.trashed) {
					recordUndo({kind: 'controls', actId, turnId: turn_id ? String(turn_id).slice(0, 160) : undefined, grantId: session.grantId, authorId: author.id, file: resolved.file, note_ref: resolved.note_ref, previousFields: previous, afterDigest: sha256(nextText)});
				}
				return {
					file: resolved.file,
					note_ref: resolved.note_ref,
					resolved: !resolved.exactRef,
					changed,
					previous,
					act,
					controls: afterSnap,
					revision: sha256(nextText),
				};
			});
		},

		async notesUndo(request = {}) {
			const {act, author, turn_id, label} = request;
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			const entry = [...undoLog].reverse().find(row => row.kind === 'controls' && row.actId === act && row.grantId === grantId);
			if (!entry) return {refused: 'notes_act_unavailable'};
			if (entry.authorId !== author.id) return {refused: 'notes_act_not_owned'};
			const res = await host.notesSet({...entry.previousFields, note_ref: entry.note_ref, expected: {source: entry.afterDigest}, author, turn_id, label, signal: request.signal});
			if (res?.act) {
				res.act = {...res.act, operation: 'notes.undo', reverses: [entry.actId]};
				const idx = undoLog.indexOf(entry);
				if (idx >= 0) undoLog.splice(idx, 1);
			}
			return res;
		},

		async notesSync(request = {}) {
			return withStore(request.signal, async session => {
				const prepared = prepareSyncedDocument(request.document);
				if (prepared.refused) return prepared;
				const {rawText, rawFilename, body, titleSeed} = prepared;
				const docDigest = sha256(body);
				const rawDigest = rawText === body ? docDigest : sha256(rawText);
				const catalog = await loadCatalog(session, {needCards: false, computeRefs: false, withHistory: true});
				const remembered = syncedNote && syncedNote.grantId === session.grantId && typeof syncedNote.noteRef === 'string'
					? syncedNote : null;

				if (remembered) {
					const existingFile = await findFileByRef(session, catalog.noteRows, remembered.noteRef);
					if (!existingFile) {
						return {
							refused: 'notes_changed',
							note_ref: remembered.noteRef,
							hint: 'The synced note is no longer at its previous name (it may have been renamed or removed on another device), so nothing was overwritten. Call read {document, search:""} to find it, or open {document, note:"new", title, text} to save a new note.',
						};
					}
					const current = await session.store.get(existingFile);
					const currentText = current ? decodeUtf8(current.bytes) : null;
					if (currentText === null) {
						return {
							refused: 'notes_changed',
							note_ref: remembered.noteRef,
							file: existingFile,
							hint: syncConflictHint(existingFile, remembered.noteRef),
						};
					}
					const remoteDigest = sha256(currentText);
					if (remoteDigest === docDigest || remoteDigest === rawDigest) {
						onSyncedNote?.({grantId: session.grantId, noteRef: remembered.noteRef, digest: remoteDigest});
						return {
							synced: true,
							complete: true,
							unchanged: true,
							up_to_date: true,
							status: 'up_to_date',
							note_ref: remembered.noteRef,
							file: existingFile,
							title: noteTitleText(existingFile, currentText),
							saved: currentText,
							message: `Already up to date in Notes as ${existingFile}.`,
						};
					}
					if (remoteDigest !== remembered.digest) {
						return {
							refused: 'notes_changed',
							note_ref: remembered.noteRef,
							file: existingFile,
							hint: syncConflictHint(existingFile, remembered.noteRef),
						};
					}
					{ const law = lawRefusal(currentText, body, {copied: true}); if (law) return law; }
					const snap = await saveHistorySnapshot(session, existingFile, current.bytes, {device: request.by, historyRows: catalog.historyRows, signal: request.signal});
					if (!snap.ok) return historyRefusal(session, existingFile, current.rev);
					try {
						await sent(session.store.put(existingFile, encoder.encode(body), {ifRev: current.rev}));
					} catch (error) {
						if (error?.code === 'conflict') {
							return {
								refused: 'notes_changed',
								note_ref: remembered.noteRef,
								file: existingFile,
								hint: syncConflictHint(existingFile, remembered.noteRef),
							};
						}
						throw error;
					}
					onSyncedNote?.({grantId: session.grantId, noteRef: remembered.noteRef, digest: docDigest});
					const actId = 'notes-source:' + remembered.noteRef + ':' + crypto.randomUUID();
					const act = makeAct({id: actId, documentId: remembered.noteRef, operation: 'notes.sync', by: request.by, turn_id: request.turn_id, label: request.label});
					if (request.author?.kind === 'agent' && typeof request.author.id === 'string' && request.author.id) {
						recordUndo({
							kind: 'source',
							actId,
							turnId: request.turn_id ? String(request.turn_id).slice(0, 160) : undefined,
							grantId: session.grantId,
							authorId: request.author.id,
							file: existingFile,
							note_ref: remembered.noteRef,
							beforeText: currentText,
							afterDigest: docDigest,
						});
					}
					return {
						synced: true,
						complete: true,
						unchanged: false,
						updated: true,
						status: 'updated',
						note_ref: remembered.noteRef,
						file: existingFile,
						title: noteTitleText(existingFile, body),
						saved: body,
						act,
						message: `Updated ${existingFile} in Notes.`,
					};
				}

				const rowByKey = new Map();
				for (const name of catalog.noteRows.keys()) rowByKey.set(M.noteNameKey(name), name);
				const preferredFile = M.noteFileName(titleSeed, []);
				const candidates = [];
				for (const probe of [rawFilename && M.isNoteFile(rawFilename) ? rawFilename : '', preferredFile]) {
					const actual = probe ? rowByKey.get(M.noteNameKey(probe)) : null;
					if (actual && !candidates.includes(actual)) candidates.push(actual);
				}
				for (const candidate of candidates) {
					const got = await session.store.get(candidate);
					const existingText = got ? decodeUtf8(got.bytes) : null;
					if (existingText !== null && (existingText === rawText || existingText === body)) {
						const note_ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, candidate);
						const matchedDigest = sha256(existingText);
						onSyncedNote?.({grantId: session.grantId, noteRef: note_ref, digest: matchedDigest});
						return {
							synced: true,
							complete: true,
							unchanged: true,
							up_to_date: true,
							status: 'up_to_date',
							note_ref,
							file: candidate,
							title: noteTitleText(candidate, existingText),
							saved: existingText,
							message: `Already up to date in Notes as ${candidate}.`,
						};
					}
				}

				{ const law = lawRefusal('', body, {copied: true}); if (law) return law; }
				let file = M.noteFileName(titleSeed, [...catalog.noteRows.keys()]);
				plainName(file);
				const bytes = encoder.encode(body);
				for (let attempt = 0; attempt < 4; attempt++) {
					try {
						await sent(session.store.put(file, bytes, {ifAbsent: true}));
						break;
					} catch (error) {
						if (error?.code !== 'conflict' || attempt === 3) throw error;
						const refreshed = await listStore(session.store);
						file = M.noteFileName(titleSeed, refreshed.map(r => r.name));
						plainName(file);
					}
				}
				const note_ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, file);
				onSyncedNote?.({grantId: session.grantId, noteRef: note_ref, digest: docDigest});
				const actId = 'notes-source:' + note_ref + ':' + crypto.randomUUID();
				const act = makeAct({id: actId, documentId: note_ref, operation: 'notes.sync', by: request.by, turn_id: request.turn_id, label: request.label});
				return {
					synced: true,
					complete: true,
					unchanged: false,
					status: 'created',
					note_ref,
					file,
					title: noteTitleText(file, body),
					saved: body,
					act,
					message: `Saved to Notes as ${file}.`,
				};
			});
		},
	};
	return host;
}
