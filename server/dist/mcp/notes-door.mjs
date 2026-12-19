// SPDX-License-Identifier: AGPL-3.0-only
import {sha256} from '../kit/ledger/hash.mjs';
import {enforceWill, minimalSplice} from '../agent/kernel.mjs';
import * as M from '../notes/model.mjs';
import * as L from '../notes/links.mjs';
import {buildSearchIndex, search, confirmSearch} from '../notes/search.mjs';
import {plainName} from '../notes/plain-store.mjs';
import {openGrantedStore, noteRefForFile} from './notes-grant.mjs';

const CARDS_FILE = '.rapier-cards.json';
const NO_GRANT_HINT = 'No notes library is granted. Open Rapier Notes, open Sync, and turn on Agent access, then pair with show {target:"pair", code} or use your connected account. A folder on a device stays out of reach.';
const REVOKED_HINT = 'Access to this notes library was revoked. Open Rapier Notes, open Sync, and turn on Agent access to grant it again.';

const encoder = new TextEncoder();
const utf8Fatal = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function decodeUtf8(bytes) {
	if (!(bytes instanceof Uint8Array)) return null;
	try { return utf8Fatal.decode(bytes); } catch { return null; }
}

function parseCardsDoc(bytes) {
	if (!bytes) return {version: 1, notes: {}, sections: {at: 0, list: []}};
	try {
		const parsed = JSON.parse(utf8Fatal.decode(bytes));
		if (parsed?.version === 1 && parsed.notes && typeof parsed.notes === 'object' && !Array.isArray(parsed.notes)) {
			const list = Array.isArray(parsed.sections?.list) ? parsed.sections.list.filter(s => typeof s === 'string') : [];
			const at = Number.isSafeInteger(parsed.sections?.at) ? parsed.sections.at : 0;
			return {...parsed, version: 1, notes: {...parsed.notes}, sections: {...parsed.sections, at, list}};
		}
	} catch {}
	return {version: 1, notes: {}, sections: {at: 0, list: []}};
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

export function createDoorNotesHost({env, grantId, hadGrant = false, readReceipts = new Map(), undoLog = [], nextSeq = () => 0}) {
	const ungranted = (revoked = hadGrant) => ({
		availability: 'unavailable',
		reason: revoked ? 'notes_grant_revoked' : 'notes_not_configured',
		hint: revoked ? REVOKED_HINT : NO_GRANT_HINT,
		notes: [],
	});

	async function withStore(signal, fn) {
		if (!grantId) return ungranted(hadGrant);
		const opened = await openGrantedStore(env, grantId, {signal});
		if (!opened.available) {
			if (opened.revoked) {
				readReceipts.clear();
				undoLog.length = 0;
				return ungranted(true);
			}
			return {availability: 'unavailable', reason: opened.reason || 'notes_store_unreachable', hint: opened.hint || 'Notes storage is unavailable right now.', notes: []};
		}
		try {
			return await fn(opened);
		} catch (error) {
			if (error?.name === 'AbortError' || signal?.aborted) return {refused: 'cancelled'};
			if (error?.code === 'notes_library_too_large')
				return {availability: 'unavailable', reason: 'notes_library_too_large', hint: 'This synced library has more notes than the free server can scan in one request. Read or edit a note by its exact filename.', notes: []};
			if (error?.code === 'conflict') return {refused: 'notes_changed'};
			if (error?.code === 'auth' || error?.code === 'permission')
				return {availability: 'unavailable', reason: 'notes_sync_sign_in_required', hint: 'Storage refused access. Check Sync in Notes and grant the library again.', notes: []};
			if (error?.code === 'connection' || error?.code === 'authority')
				return {availability: 'unavailable', reason: 'notes_destination_changed', hint: 'The synced folder marker changed. Check Sync in Notes.', notes: []};
			return {refused: 'notes_store_unreachable'};
		} finally {
			opened.store?.pause?.();
		}
	}

	async function listStore(store) {
		await store.beginPoll?.();
		try { return await store.list(); }
		finally { store.endPoll?.(); }
	}

	async function loadCatalog(session) {
		const listed = await listStore(session.store);
		const noteRows = new Map();
		let hasCards = false;
		for (const row of listed) {
			if (row.name === CARDS_FILE) { hasCards = true; continue; }
			if (M.isNoteFile(row.name)) noteRows.set(row.name, row);
		}
		const cardsRaw = session.cards && hasCards ? await session.store.get(CARDS_FILE) : null;
		const cardsDoc = parseCardsDoc(cardsRaw?.bytes);
		const refByFile = new Map(), fileByRef = new Map();
		for (const file of noteRows.keys()) {
			const ref = await noteRefForFile(env.EDITOR_KEY_SECRET, session.grantId, file);
			refByFile.set(file, ref);
			fileByRef.set(ref, file);
		}
		const index = buildModelIndex([...noteRows.keys()], cardsDoc);
		return {noteRows, cardsDoc, cardsRev: cardsRaw?.rev || null, refByFile, fileByRef, index};
	}

	const MAX_DOOR_NOTES_FETCHES = 36;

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

	async function writeCards(store, cardsDoc, cardsRev) {
		const bytes = encoder.encode(JSON.stringify(cardsDoc));
		return store.put(CARDS_FILE, bytes, cardsRev ? {ifRev: cardsRev} : {ifAbsent: true});
	}

	const host = {
		notesReadReceipts: readReceipts,

		async notesFind(request = {}) {
			return withStore(request.signal, async session => {
				const {query = ''} = request;
				const catalog = await loadCatalog(session);
				if (!query && catalog.noteRows.size > MAX_DOOR_NOTES_FETCHES) {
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
				const {texts} = await loadAllTexts(session.store, catalog.noteRows);
				let matchedFiles = null;
				if (query) {
					const built = buildSearchIndex(texts, catalog.index);
					const found = confirmSearch(search(built, query, {limit: Math.max(1, texts.size)}), texts);
					if (found.confirm.length) return {refused: 'notes_search_incomplete'};
					matchedFiles = new Set(found.results.map(r => r.file));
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
						section: M.sectionOf(entry, catalog.index.sections),
						skill: entry.skill === true,
						...(Number.isFinite(entry.modified) ? {modified: entry.modified} : {}),
					});
				}
				return rows;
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
						const got = await session.store.get(target.file);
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
				const catalog = await loadCatalog(session);
				if (target.kind === 'create') {
					const body = title && !/^#\s/.test(text) ? '# ' + title + '\n\n' + text : text;
					if (enforceWill('', body, [minimalSplice('', body)], {docKind: 'markdown'})) return {refused: 'document_law'};
					const existing = [...catalog.noteRows.keys()];
					let file = M.noteFileName(title || body, existing);
					plainName(file);
					const bytes = encoder.encode(body);
					try {
						await session.store.put(file, bytes, {ifAbsent: true});
					} catch (error) {
						if (error?.code !== 'conflict') throw error;
						const refreshed = await listStore(session.store);
						file = M.noteFileName(title || body, refreshed.map(r => r.name));
						plainName(file);
						await session.store.put(file, bytes, {ifAbsent: true});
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
				const current = await session.store.get(resolved.file);
				if (!current) return {refused: 'notes_target_missing'};
				const beforeText = decodeUtf8(current.bytes);
				if (beforeText === null) return {refused: 'notes_target_missing'};
				if (sha256(beforeText) !== base) return {refused: 'notes_changed'};
				if (enforceWill(beforeText, text, [minimalSplice(beforeText, text)], {docKind: 'markdown'})) return {refused: 'document_law'};
				const changed = text !== beforeText;
				if (changed) {
					await session.store.put(resolved.file, encoder.encode(text), {ifRev: current.rev});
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
				if (enforceWill(currentText, entry.beforeText, [minimalSplice(currentText, entry.beforeText)], {docKind: 'markdown'}))
					return {refused: 'document_law'};
				const applied = entry.beforeText !== currentText;
				if (applied) await session.store.put(entry.file, encoder.encode(entry.beforeText), {ifRev: current.rev});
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
			const {note_ref, expected, author, turn_id, label} = request;
			const fields = Object.fromEntries(M.NOTE_CONTROL_FIELDS.filter(key => Object.hasOwn(request, key)).map(key => [key, request[key]]));
			if (Object.hasOwn(fields, 'reminder')) return {refused: 'notes_reminder_app_only'};
			if (!(author?.kind === 'agent' && typeof author.id === 'string' && author.id)) return {refused: 'notes_author_unavailable'};
			if (!expected?.source) return {refused: 'notes_read_required'};
			return withStore(request.signal, async session => {
				const catalog = await loadCatalog(session);
				const resolved = await resolveSelector(note_ref, catalog, session.store);
				if (!resolved) return {refused: 'notes_reference_invalid'};
				const current = await session.store.get(resolved.file);
				if (!current) return {refused: 'notes_target_missing'};
				const beforeText = decodeUtf8(current.bytes);
				if (beforeText === null) return {refused: 'notes_target_missing'};
				if (sha256(beforeText) !== expected.source) return {refused: 'notes_changed'};
				const beforeSnap = M.noteControlsSnapshot(catalog.index, resolved.file, beforeText);
				let updated;
				try { updated = M.setNoteControls(catalog.index, resolved.file, fields, {text: beforeText, app: false}); }
				catch (error) { return {refused: error?.code || 'notes_fields_invalid'}; }
				const nextText = updated.text;
				if (nextText !== beforeText && enforceWill(beforeText, nextText, [minimalSplice(beforeText, nextText)], {docKind: 'markdown'}))
					return {refused: 'document_law'};
				const nextEntry = updated.index.notes[resolved.file];
				if (!session.cards && ['pinned', 'colour', 'section', 'archived'].some(k => Object.hasOwn(fields, k)))
					return {refused: 'notes_controls_unavailable'};
				if (nextEntry.trashed) {
					await session.store.remove(resolved.file, {ifRev: current.rev});
					if (session.cards && catalog.cardsDoc.notes[resolved.file]) {
						const nextCards = {...catalog.cardsDoc, notes: {...catalog.cardsDoc.notes}};
						delete nextCards.notes[resolved.file];
						await writeCards(session.store, nextCards, catalog.cardsRev);
					}
				} else {
					if (nextText !== beforeText) {
						await session.store.put(resolved.file, encoder.encode(nextText), {ifRev: current.rev});
					}
					if (session.cards && ['pinned', 'colour', 'section', 'archived'].some(k => Object.hasOwn(fields, k))) {
						const now = Date.now();
						const priorCard = catalog.cardsDoc.notes[resolved.file] || {};
						const nextCard = {
							...priorCard,
							at: now,
							pinned: nextEntry.pinned === true,
							colour: nextEntry.colour || '',
							category: nextEntry.category || '',
							archived: nextEntry.archived === true,
						};
						const nextSectionNames = updated.index.sections.map(s => s.name);
						const sectionsChanged = JSON.stringify(nextSectionNames) !== JSON.stringify(catalog.cardsDoc.sections.list);
						const nextCards = {
							...catalog.cardsDoc,
							notes: {...catalog.cardsDoc.notes, [resolved.file]: nextCard},
							sections: {...catalog.cardsDoc.sections, list: nextSectionNames, at: sectionsChanged ? now : catalog.cardsDoc.sections.at},
						};
						await writeCards(session.store, nextCards, catalog.cardsRev);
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
				const catalog = await loadCatalog(session);
				const {texts} = await loadAllTexts(session.store, catalog.noteRows);
				let conflicts = 0;
				for (const text of texts.values()) if (text.includes('<!-- note-conflict:v1')) conflicts++;
				return {synced: true, complete: true, held: 0, conflicts};
			});
		},
	};
	return host;
}
