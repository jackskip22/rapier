import {cloneJSON, equalJSON, equalJSONFields, inheritJSON, inheritJSONField, forkReceiptJSON} from './json-custody.mjs';
import {deleteIdleScratch} from './delete-intent.mjs';
import {encodeImportReceipt, isImportReceiptFile, importReceiptMembers} from './import-storage.mjs';
import {mapImportBatch} from './import-concurrency.mjs';
import {createOwner, OWNER_JOURNAL_FILE, isStagingFile, journalTexts} from './owner.mjs';
import {syncAlone} from './sync-alone.mjs';
import {SYNC_STATE_FILE, readSyncStateBytes, syncStateWrite, decodeSyncState, encodeSyncState} from './sync-state.mjs';
import {createRecordings} from './recording.mjs';
import {escapeImageAlt} from '../spec/md-assets.mjs';
import {isFilePath, isStoredFile, fileHref, filesOf, filePaths, relinkFiles, noteFolder, noteFilePath, planFileMove, linkSeconds, placeImported} from './note-files.mjs';
import {attachmentIntake} from './attachments.mjs';
import {exactBytes, sameBytes, sha256, storedFileDigest, checkByteAbort, blobByteChunks, digestByteChunks} from './integrity.mjs';
import {NOTES_INDEX_FILE, isNoteFile, isNewNoteFile, isSigned, isMarkdownNote, isCodeFile, codeFileName, keptFileName, noteNameKey, isAttachmentName, attachmentFileName, reconcile, noteFileName, admitIdentities, parseIndex, serializeIndex, addSection, admitSection, isBuiltinSectionName, setCollapsed, orderAfter, noteControlValues, setNoteControls, noteControlGroups, noteControlsSnapshot, stampNoteControls, NOTE_CONTROL_GROUPS, sameButSpacing} from './model.mjs';
import {cardPropertiesOf, noteDates, setCardProperties} from './frontmatter.mjs';
import {setAsideParts, recoverTrash, runTrash, markTrashed, reviveTrashed, deletionRefusal, createHistoryReferenceClient} from './trash.mjs';
import {buildLinkIndex, resolveLinkIndex, renameLinks, renameFiles, scanLinks} from './links.mjs';
const leafFilename = f => typeof f === 'string' && f.includes('/') ? f.slice(f.lastIndexOf('/') + 1) : f;
import {inspectTextConflicts, mapTextConflictVariants, mergeText, canonicalJSON} from './merge.mjs';
import {appendImportReceipt, finishImportReceipt, importUndoReadiness, planImportUndo, recordImportUndo, importUndoSections, prepareImportWrites, prepareImportHistory, recordImportSections} from './import-receipt.mjs';
import {recordingName, audioMime} from './audio.mjs';
import {INPUT_OPERATION, manifestName, renameMark, parseManifest, parseCanonical, materialize, recordVersion, serializeManifest, readCanonical, freshCanonical, appendCanonical, carryCanonical, ledgerSettledBy, savedSince, adoptCanonical, canonicalSources, createHistoryPreparation, controlsAct, thin, bindMedia, checkVersionMedia, checkInverseMedia} from './history.mjs';
import {transformText} from '../kit/ledger/source.mjs';
import {applyReminderActions, changeReminders} from './model.mjs';
import {restoreSnapshot as planSnapshot, restoreSnapshotStream as planSnapshotStream} from './restore.mjs';
import {backupNames} from './backup-folder.mjs';
import {prepareLockedNote, dropConflicts, createPrivateDrafts as privateDraftStorage} from './locked.mjs';
import {lockReplicaCheckpoint, readReplicaCheckpoint, withoutProofs} from './sync-checkpoint.mjs';
import {cardMarks, cleanMarks, markOf} from './sync-card-parts.mjs';
const NOT_ADDED = 'Couldn’t add the file. Try again.';
function broughtWords(record) { return record?.transaction.baseRevision === 0 && record.beforeHash.startsWith('0:') && /^notes\.(?!input$)/.test(record.transaction.operation) && record.splices.some(row => row.inserted); }
function undidArrival(records, known) {
	return broughtWords(records[0]) && records.slice(known).some(({transaction: act}) => [act.reverts, act.sourceTransactionId, ...(act.sourceTransactionIds || [])].includes(records[0].transaction.id));
}

export function createPrivateDrafts(options) { return privateDraftStorage(options); }

const copy = cloneJSON;
const foldedIndexNames = new WeakMap();
const eq = equalJSON;
const fail = (code, message) => Object.assign(new Error(message), {code});
const prepareMutation = async prepare => {
	try { return await prepare(); }
	catch (error) { throw Object.assign(new Error(error?.message || 'The note mutation was not admitted.', {cause: error}),
		{name: error?.name || 'Error', code: error?.code, notesMutationStarted: false}); }
};
const decode = bytes => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
const decodeIndex = bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes);
function prepareRestoreWriter(bytes) {
	const text = decode(bytes), raw = JSON.parse(text.replace(/^\uFEFF/, ''));
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('corrupt', 'The notes index does not have the shape of one.');
	const whitespace = at => /[\t\r\n ]/.test(text[at]);
	const skip = at => { while (whitespace(at)) at++; return at; };
	const stringEnd = start => {
		let at = start + 1;
		while (at < text.length) {
			const char = text[at++];
			if (char === '\\') at++;
			else if (char === '"') return at;
		}
	};
	let at = skip(text.charCodeAt(0) === 0xfeff ? 1 : 0) + 1, start = -1, end = -1;
	for (;;) {
		at = skip(at);
		if (text[at] === '}') break;
		const keyEnd = stringEnd(at), key = JSON.parse(text.slice(at, keyEnd));
		at = skip(skip(keyEnd) + 1);
		const valueStart = at; let depth = 0;
		while (at < text.length) {
			const char = text[at];
			if (char === '"') { at = stringEnd(at); continue; }
			if (char === '{' || char === '[') depth++;
			else if (char === '}' || char === ']') { if (!depth) break; depth--; }
			else if (char === ',' && !depth) break;
			at++;
		}
		if (key === 'folderDeviceId') {
			start = valueStart; end = at;
			while (whitespace(end - 1)) end--;
		}
		if (text[at] === '}') break;
		at++;
	}
	const left = start < 0 ? text.slice(0, at) + (Object.keys(raw).length ? ',' : '') + '"folderDeviceId":' : text.slice(0, start);
	const right = text.slice(start < 0 ? at : end);
	return writer => exactBytes(left + JSON.stringify(writer) + right);
}
const digest = value => value == null ? null : sha256(value);
const inverseMediaRelocations = note => (expected, actual) => {
	if (expected.length !== actual.length) return null;
	const result = new Map();
	for (let i = 0; i < expected.length; i++) {
		const before = expected[i], after = actual[i];
		if (before.pos !== after.pos || before.removed !== after.removed) return null;
		let text = before.inserted;
		const from = filesOf(before.inserted, note), to = filesOf(after.inserted, note), mapping = new Map();
		if (from.length !== to.length) return null;
		for (let j = 0; j < from.length; j++) if (from[j].path !== to[j].path) {
			if (mapping.has(from[j].path) && mapping.get(from[j].path) !== to[j].path) return null;
			mapping.set(from[j].path, to[j].path);
			if (result.has(to[j].path) && result.get(to[j].path) !== from[j].path) return null;
			result.set(to[j].path, from[j].path);
		}
		text = relinkFiles(text, note, mapping);
		if (text !== after.inserted) return null;
	}
	return result;
};
const reserved = new Set(['deleteOwner', 'deleteCheckpoint', 'folderGeneration', 'folderDeviceId', 'ownerNotice', 'transaction', 'noteCounters', 'deletions', 'tombstones', 'assetTombstones', 'assetRevivals', 'missingFiles', 'imports']);

function applyCardFromText(index, file, text, {priorText = null, explicitExtra = null, authoritative = false, vault = false} = {}) {
	if (!isMarkdownNote(file) || typeof text !== 'string' || !index.notes[file]) return {index, changed: false};
	const card = cardPropertiesOf(text), said = vault ? index.notes[file].said || {} : null;
	if (!authoritative && priorText === null && !card.hasAny) return {index, changed: false};
	const prior = priorText === null ? null : cardPropertiesOf(priorText);
	let next = index, entry = next.notes[file], changed = false;
	const own = key => explicitExtra && Object.hasOwn(explicitExtra, key);
	const mut = () => {
		if (entry === index.notes[file]) {
			entry = inheritJSON({...entry}, entry);
			next = inheritJSON({...next, notes: inheritJSON({...next.notes, [file]: entry}, next.notes)}, next);
		}
		changed = true;
	};
	const speaks = (key, field) => said ? card[key] !== said[key] : authoritative || (prior ? card[key] !== prior[key] : card[key] !== undefined && !own(field));
	if (speaks('pin', 'pinned')) {
		const want = card.pin === true;
		if (entry.pinned !== want) { mut(); entry.pinned = want; }
	}
	if (speaks('color', 'colour')) {
		const want = card.color || '';
		if ((entry.colour || '') !== want) { mut(); entry.colour = want; }
	}
	if (speaks('archive', 'archived')) {
		const want = card.archive === true;
		if (entry.archived !== want) {
			mut(); entry.archived = want;
			if (want) { entry.trashed = false; delete entry.trashedAt; delete entry.trashDigest; delete entry.trashRevision; }
		}
	}
	if (!said && authoritative ? card.section !== undefined || !file.includes('/') : speaks('section', 'category')) {
		const raw = card.section || '';
		if (raw) {
			const admitted = admitSection(next, raw);
			if (admitted.name && (admitted.added || (entry.category || '') !== admitted.name)) {
				mut();
				next = inheritJSON({...admitted.index, notes: next.notes}, admitted.index);
				entry.category = admitted.name;
			}
		} else if (entry.category) {
			mut(); entry.category = '';
		}
	}
	if (card.order && (speaks('order', 'order') || !said && authoritative)) {
		if (entry.order !== card.order) { mut(); entry.order = card.order; }
	}
	if (said) {
		const {hasAny, ...now} = card;
		if (!equalJSON(now, said)) { mut(); if (hasAny) entry.said = now; else delete entry.said; }
	}
	return {index: next, changed};
}

function projectEntryToText(text, beforeEntry, afterEntry) {
	if (typeof text !== 'string' || !afterEntry) return text;
	const priorCard = cardPropertiesOf(text);
	const orderChanged = Boolean(beforeEntry && beforeEntry.order && afterEntry.order && beforeEntry.order !== afterEntry.order);
	return setCardProperties(text, {
		pin: afterEntry.pinned === true,
		color: afterEntry.colour || '',
		section: afterEntry.category || '',
		archive: afterEntry.archived === true,
		...((orderChanged || priorCard.order !== undefined) && afterEntry.order ? {order: afterEntry.order} : {}),
	});
}

export function applyMetadata(base, wanted, fresh) {
	const out = copy(fresh);
	const field = (holder, key) => ({value: holder?.[key], holder, key});
	const same = (a, b) => a.holder && b.holder ? equalJSONFields(a.holder, a.key, b.holder, b.key) : eq(a.value, b.value);
	const merge = (beforeCell, afterCell, nowCell, path = []) => {
		const before = beforeCell.value, after = afterCell.value, now = nowCell.value;
		if (same(beforeCell, afterCell)) return nowCell;
		if (path.length === 1 && reserved.has(path[0])) return nowCell;
		if (path.length === 2 && path[0] === 'notes' && (!before || !after || !now || before.id !== now.id)) throw fail('changed', 'This note changed or moved. Open the cards again before changing it.');
		let secPos = -1;
		if (path.length === 1 && path[0] === 'sections' && Array.isArray(before) && Array.isArray(after) && after.length > before.length && before.every(row => { const at = after.findIndex((n, i) => i > secPos && eq(n, row)); if (at < 0) return false; secPos = at; return true; })) {
			const rows = copy(now || []);
			for (const row of after) if (!before.some(n => eq(n, row))) {
				const present = rows.find(n => n.name === row.name);
				if (present && !eq(row, present)) throw fail('changed', 'This section changed in another page. Open the cards again.');
				if (!present) { const next = after.slice(after.indexOf(row) + 1).map(n => rows.findIndex(m => m.name === n.name)).find(i => i >= 0); rows.splice(next ?? rows.length, 0, copy(row)); }
			}
			return {value: rows};
		}
		if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
			const result = now && typeof now === 'object' ? copy(now) : {};
			for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
				if (['__proto__', 'constructor', 'prototype'].includes(key)) { if (!equalJSONFields(before, key, after, key)) throw fail('plan', 'This metadata key cannot be changed here.'); continue; }
				const chosen = merge(field(before, key), field(after, key), field(now, key), [...path, key]);
				if (chosen.value === undefined) delete result[key];
				else { result[key] = chosen.value; inheritJSONField(result, key, chosen.holder, chosen.key); }
			}
			return {value: result};
		}
		if (!same(nowCell, beforeCell) && !same(nowCell, afterCell)) throw fail('changed', 'This choice changed in another page. Open the cards again before changing it.');
		return {...afterCell, value: after === undefined ? undefined : copy(after)};
	};
	return merge({value: base}, {value: wanted}, {value: out}).value;
}

export async function planFolderRename({index, files, bodies}, {file, id, expectedDigest, wanted, linking, relink = null, ascii = false, now = Date.now(), readHistory, author = {kind: 'human', id: 'notes-local'}} = {}) {
	let dropped = 0, patched = 0;
	if (linking === undefined && files.some(name => !bodies.has(name))) throw fail('changed', 'The folder gained a note while its links were being checked. Try renaming again.');
	if (!bodies.has(file) || index.notes[file]?.id !== id || await digest(bodies.get(file)) !== expectedDigest) throw fail('changed', 'The note changed before it could be renamed. Its words and name were kept.');
	if (wanted === file) return {index, file, patched: 0, dropped: 0};
	const names = files;
	const code = isCodeFile(file), fits = code ? isCodeFile(wanted) : isMarkdownNote(wanted);
	const destination = fits && isNewNoteFile(wanted) && !names.some(name => name !== file && name.normalize('NFC').toLowerCase() === wanted.normalize('NFC').toLowerCase()) && !(ascii && /[^\x00-\x7f]/.test(wanted)) ? wanted
		: code ? codeFileName(wanted.replace(/\.[A-Za-z0-9]+$/, '') + file.slice(file.lastIndexOf('.')), names.filter(name => name !== file), {ascii}) : noteFileName(wanted.replace(/\.md$/i, ''), names, {ascii});
	if (!destination) throw fail('name', 'That name cannot hold this file. Its words and name were kept.');
	if (destination === file) return {index, file, patched: 0, dropped: 0};
	const texts = new Map();
	for (const [name, bytes] of bodies) if (isMarkdownNote(name)) try { texts.set(name, decode(bytes)); } catch (_) { dropped++; }
	const variantPatches = new Map();
	for (const [name, text] of texts) {
		const changed = mapTextConflictVariants(text, variant => {
			const source = new Map([[name, variant]]), links = buildLinkIndex(source);
			links.files = new Set(files); resolveLinkIndex(links);
			return renameLinks(links, source, file, destination)[0]?.text ?? variant;
		});
		if (changed === text) continue;
		texts.set(name, changed); variantPatches.set(name, {file: name, text: changed});
		const before = inspectTextConflicts(text, {nested: true}), after = inspectTextConflicts(changed, {nested: true});
		for (let i = 0; i < before.length; i++) {
			const blockHash = await sha256(exactBytes(before[i].block));
			const variants = await Promise.all(before[i].variants.map(async value => ({device: value.device, content: await sha256(exactBytes(value.text))})));
			for (const record of index.conflicts || []) if (record.path?.[0] === 'notes' && record.path[1] === index.notes[name]?.id && record.path[2] === 'text' && record.blockHash === blockHash &&
				Array.isArray(record.variants) && record.variants.length === variants.length && record.variants.every((value, i) => value.device === variants[i].device && value.content === variants[i].content)) {
				record.blockHash = await sha256(exactBytes(after[i].block));
				record.variants = await Promise.all(after[i].variants.map(async value => ({device: value.device, content: await sha256(exactBytes(value.text))})));
			}
		}
	}
	const links = buildLinkIndex(texts); links.files = new Set(files); resolveLinkIndex(links);
	const patches = [...new Map([...variantPatches, ...renameLinks(links, texts, file, destination).map(patch => [patch.file, patch])]).values()];
	const self = patches.find(patch => patch.file === file);
	let body = self ? exactBytes(self.text) : bodies.get(file);
	const moved = relink && !code ? relink(decode(body), destination) : null, selfText = moved !== null && moved !== decode(body) ? moved : self?.text;
	if (selfText !== undefined) body = exactBytes(selfText);
	const caseOnly = destination.normalize('NFC').toLowerCase() === file.normalize('NFC').toLowerCase();
	const writes = [{file: destination, bytes: body, createOnly: true, ...(caseOnly ? {caseSource: file} : {})}];
	for (const patch of patches) {
		if (patch.file === file) continue;
		const bytes = exactBytes(patch.text); writes.push({file: patch.file, bytes, expectedDigest: await sha256(bodies.get(patch.file)), requires: destination});
		index.notes[patch.file].revision = 'sha256:' + await sha256(bytes); index.notes[patch.file].modified = now;
	}
	patched = writes.length - 1;
	index.notes[destination] = inheritJSON({...index.notes[file], revision: 'sha256:' + await sha256(body)}, index.notes[file]); delete index.notes[file];
	const canonical = [];
	for (const row of writes.slice()) {
		const originalFile = row.file === destination ? file : row.file, entry = index.notes[row.file];
		if (!entry?.canonicalHistory) continue;
		if (typeof readHistory !== 'function') throw fail('notes_history_unavailable', 'Renaming this note requires its complete canonical history.');
		const path = 'history/' + manifestName(entry.id), prior = await readHistory(path), manifest = parseManifest(prior, {noteId: entry.id, now});
		const before = readCanonical(manifest, decode(bodies.get(originalFile)));
		if (before.ledger.sha256 !== entry.canonicalHistory) throw fail('notes_history_unavailable', 'The renamed note does not prove its history.');
		const appended = appendCanonical(manifest, {text: decode(row.bytes), metadata: {...before.metadata, filename: leafFilename(row.file)}, author, now, operation: 'notes.rename.links'});
		entry.canonicalHistory = appended.ledger.sha256;
		const history = await recordVersion(appended.manifest, {file: row.file, text: decode(row.bytes), entry, reason: 'rename', now});
		for (const write of history.writes) {
			const name = 'history/' + write.name, held = name === path ? prior : await readHistory(name), existing = writes.find(row => row.file === name);
			if (existing) { if (await digest(existing.bytes) !== await digest(write.bytes)) throw fail('notes_history_unavailable', 'The rename produced conflicting history bytes.'); continue; }
			if (write.immutable && held != null) { if (await digest(held) !== await digest(write.bytes)) throw fail('notes_history_unavailable', 'A retained history object changed.'); continue; }
			writes.push({file: name, bytes: write.bytes, expectedDigest: await digest(held)});
		}
		canonical.push({file: row.file, id: entry.id, history: path, ledger: appended.ledger.sha256});
	}
	const patchedFiles = patches.filter(patch => patch.file !== file).map(patch => ({file: patch.file, text: patch.text}));
	return {kind: 'rename', index, file: destination, patched, dropped, patchedFiles, ...(selfText !== undefined ? {selfText} : {}), writes, removes: [{file, expectedDigest, requires: destination}], ...(canonical.length ? {canonical} : {})};
}

export function createFolder({store, scope = 'notes', locks, channel, shared = true, timeoutMs = 1500, onInvalidate, onPending, admissionGuard, keep = null, clock = Date.now, namespace = () => crypto.randomUUID().replace(/-/g, '')} = {}) {
	const isShared = () => typeof shared === 'function' ? !!shared() : !!shared;
	let deviceId = '';
	const vaultSeenRevs = new Map(), vaultSeenStamps = new Map();
	const identify = index => {
		const previous = index.folderDeviceId;
		deviceId = index.folderDeviceId || namespace();
		index.folderDeviceId = deviceId;
		const assigned = admitIdentities(index, deviceId);
		return previous !== deviceId || assigned.length > 0;
	};
	const relinkHistories = async index => {
		const files = Object.keys(index.notes).filter(file => !index.notes[file].id && !index.notes[file].canonicalHistory);
		if (!files.length) return;
		const held = new Set(Object.values(index.notes).map(entry => entry.id).filter(Boolean)), histories = [], now = clock();
		await mapImportBatch((await store.list('history/manifests')).filter(name => /^[^.].*![1-9][0-9]*\.json$/.test(name)), async name => {
			const noteId = name.slice(0, -5).replace(/!([0-9]+)$/, ':$1');
			if (held.has(noteId)) return;
			try { const read = parseCanonical(await store.read('history/manifests/' + name), {noteId, now}); histories.push({noteId, ledger: read.ledger.sha256, words: read.ledger.head.sha256, leaf: read.metadata.filename}); } catch (_) {}
		});
		if (!histories.length) return;
		const words = new Map(); await mapImportBatch(files, async file => { words.set(file, await sha256(await store.read(file))); });
		const give = (file, row) => { index.notes[file] = {...index.notes[file], id: row.noteId, canonicalHistory: row.ledger, revision: 'sha256:' + words.get(file)}; row.given = true; };
		for (const fits of [(row, file) => row.words === words.get(file) && row.leaf === leafFilename(file), (row, file) => row.words === words.get(file), ...(store.externalVault ? [] : [(row, file) => row.leaf === leafFilename(file)])]) {
			const left = files.filter(file => !index.notes[file].id), free = histories.filter(row => !row.given);
			for (const file of left) { const rows = free.filter(row => fits(row, file)); if (rows.length === 1 && left.filter(other => fits(rows[0], other)).length === 1) give(file, rows[0]); }
		}
	};
	const owner = createOwner({store, locks, channel, shared, timeoutMs, clock, onInvalidate, onPending: () => pendingChanged(), admissionGuard, deleteKeep: keep, recover: async args => {
		const repaired = await recoverTrash({...args, clock, keep: file => owner.keepDeletion(file)});
		const listing = await store.list();
		const names = [...new Set([...Object.keys(repaired.index.notes), ...listing.filter(isNoteFile)])];
		const fixed = reconcile(repaired.index, names);
		let index = fixed.index, frontMatterChanged = false;
		const addedSet = new Set(fixed.added);
		const readEach = async files => mapImportBatch(files, async file => {
			const bytes = await store.read(file);
			return bytes && {file, bytes, rev: store.externalVault ? 'sha256:' + await sha256(bytes) : null};
		});
		const seenAt = clock(), stamps = store.externalVault ? await store.statAll('') : null;
		const dated = (file, text, rev) => {
			const entry = index.notes[file]; if (rev === entry.seen || rev === entry.revision) return;
			const said = noteDates(text), at = stamps.get(file)?.modified, modified = entry.modified === undefined ? said.modified ?? at : Math.max(said.modified ?? 0, at ?? 0) || entry.modified, created = said.created ?? entry.created ?? modified;
			index = inheritJSON({...index, notes: inheritJSON({...index.notes, [file]: inheritJSON({...entry, seen: rev, ...(modified ? {modified} : {}), ...(created ? {created} : {})}, entry)}, index.notes)}, index); frontMatterChanged = true;
		};
		for (const row of await readEach(fixed.added.filter(isMarkdownNote))) if (row) {
			let text = null; try { text = decode(row.bytes); } catch (_) {}
			if (text !== null) {
				const applied = applyCardFromText(index, row.file, text, {vault: store.externalVault});
				if (applied.changed) { index = applied.index; frontMatterChanged = true; }
				if (stamps) dated(row.file, text, row.rev);
			}
			if (row.rev) { vaultSeenStamps.delete(row.file); vaultSeenRevs.set(row.file, row.rev); }
		}
		if (store.externalVault) {
			for (const k of [...vaultSeenStamps.keys()]) if (!index.notes[k] || index.notes[k].trashed) { vaultSeenStamps.delete(k); vaultSeenRevs.delete(k); }
			const settled = new Map();
			const held = Object.keys(index.notes).filter(file => {
				if (addedSet.has(file) || index.notes[file]?.trashed || !isMarkdownNote(file)) return false;
				const at = stamps.get(file);
				if (at && Number.isSafeInteger(at.modified) && seenAt - at.modified > 2000) settled.set(file, at.size + ':' + at.modified);
				return !(settled.has(file) && vaultSeenStamps.get(file) === settled.get(file) && vaultSeenRevs.has(file));
			});
			for (const row of await readEach(held)) {
				if (!row) continue;
				const {file, bytes, rev} = row, entry = index.notes[file];
				if (vaultSeenRevs.get(file) !== rev && entry.revision !== rev) {
					let text = null; try { text = decode(bytes); } catch (_) {}
					if (text !== null) {
						const applied = applyCardFromText(index, file, text, {authoritative: true, vault: store.externalVault});
						if (applied.changed) { index = applied.index; frontMatterChanged = true; }
						dated(file, text, rev);
					}
				}
				vaultSeenRevs.set(file, rev);
				if (settled.has(file)) vaultSeenStamps.set(file, settled.get(file)); else vaultSeenStamps.delete(file);
			}
		}
		let ranks = false;
		for (const [file, entry] of Object.entries(index.notes)) {
			if (!entry.id) index.notes[file] = inheritJSON({...entry}, entry);
			if (entry.order !== repaired.index.notes[file]?.order) ranks = true;
		}
		if (!index.folderDeviceId) await relinkHistories(index);
		const identities = identify(index);
		if (fixed.added.length || ranks || identities || frontMatterChanged) return args.commitIndex(index, {kind: 'identity', reconcileFiles: true});
		return {index, listing};
	}});
	const inputReceipts = new Map();
	const syncedOver = new Map(), wroteOver = (id, digest, ledger) => { syncedOver.set(id, [...(syncedOver.get(id) || []).filter(row => row.digest !== digest || row.ledger !== ledger), {digest, ledger}].slice(-8)); };
	const beforeSync = async ({ledger, text}, admitted) => {
		for (const {transaction, splices} of ledger.records.toReversed()) {
			if (!/^notes\.sync\.(?:pull|merge)$/.test(transaction.operation)) return null;
			text = transformText(text, splices, true);
			const digest = await sha256(text); if (admitted.includes(digest)) return {digest, words: text};
		}
		return null;
	};
	const pending = new Set();
	const pendingChanged = () => { try { onPending?.(pending.size + owner.pending); } catch (_) {} };
	const tracked = job => {
		const task = (async () => await job())();
		pending.add(task);
		pendingChanged();
		const done = () => { pending.delete(task); pendingChanged(); };
		task.then(done, done);
		return task;
	};
	const settle = async () => {
		let failed;
		while (pending.size || owner.pending) {
			const work = [...pending];
			if (owner.pending) work.push(owner.settle());
			for (const result of await Promise.allSettled(work)) if (result.status === 'rejected') failed ||= result.reason;
		}
		if (failed) throw failed;
	};
	const underLease = (job, options) => tracked(async () => {
		const lease = await owner.acquire(scope, options);
		try { return await job(lease); } finally { await lease.release(); }
	});
	const owned = (job, options) => underLease(async lease => job(lease, await lease.read()), options);
	const createEntry = (index, name, extra = {}, text = null) => {
		let next = reconcile(index, [...Object.keys(index.notes), name]).index;
		const merged = inheritJSON({...next.notes[name], ...extra}, next.notes[name], extra);
		if (merged.pulledFrom && typeof merged.pulledFrom === 'object') {
			if (!Object.hasOwn(merged.pulledFrom, 'order')) merged.pulledFrom = {...merged.pulledFrom, order: merged.order || ''};
			if (merged.category && !Object.hasOwn(merged.pulledFrom, 'category')) merged.pulledFrom = {...merged.pulledFrom, category: merged.category};
		}
		next.notes[name] = merged;
		if (typeof text === 'string') next = applyCardFromText(next, name, text, {explicitExtra: extra}).index;
		const arrived = typeof extra.id === 'string' && extra.id && !Object.entries(next.notes).some(([other, entry]) => other !== name && entry.id === extra.id);
		if (!arrived) delete next.notes[name].id;
		identify(next);
		return next;
	};
	const createEntries = (index, rows) => {
		const existingKeys = Object.keys(index.notes);
		let canFastAppend = rows.length > 0, last = '', anyExplicitId = false;
		const fresh = new Set();
		for (let i = 0; i < rows.length; i++) {
			const r = rows[i];
			if (!isNoteFile(r.name) || r.name.includes('/') || fresh.has(r.name) || Object.hasOwn(index.notes, r.name)) { canFastAppend = false; }
			fresh.add(r.name);
			if (typeof r.extra?.id === 'string' && r.extra.id) anyExplicitId = true;
		}
		if (canFastAppend) {
			for (let i = 0; i < existingKeys.length; i++) {
				const e = index.notes[existingKeys[i]];
				if (!e?.order) { canFastAppend = false; break; }
				if (e.order > last) last = e.order;
			}
		}
		let scanned, notes, held;
		if (canFastAppend) {
			scanned = index;
			notes = inheritJSON({...index.notes}, index.notes);
			held = anyExplicitId ? new Set(existingKeys.map(k => index.notes[k].id).filter(Boolean)) : new Set();
		} else {
			scanned = reconcile(index, [...existingKeys, ...fresh]).index;
			notes = {}; last = '';
			for (const [file, entry] of Object.entries(scanned.notes)) if (!fresh.has(file)) { notes[file] = entry; if (entry.order > last) last = entry.order; }
			held = new Set(Object.values(notes).map(entry => entry.id).filter(Boolean));
		}
		for (const {name, text = null, extra = {}} of rows) {
			const baseEntry = canFastAppend ? {order: '', pinned: false, skill: false, archived: false, trashed: false, colour: ''} : scanned.notes[name];
			const entry = inheritJSON({...baseEntry, order: orderAfter(last), ...extra}, baseEntry, extra);
			if (entry.pulledFrom && typeof entry.pulledFrom === 'object') {
				if (!Object.hasOwn(entry.pulledFrom, 'order')) entry.pulledFrom = {...entry.pulledFrom, order: entry.order || ''};
				if (entry.category && !Object.hasOwn(entry.pulledFrom, 'category')) entry.pulledFrom = {...entry.pulledFrom, category: entry.category};
			}
			if (typeof extra.id === 'string' && extra.id && !held.has(extra.id)) held.add(extra.id); else delete entry.id;
			if (entry.order > last) last = entry.order;
			notes[name] = entry;
		}
		let next = inheritJSON({...scanned, notes}, scanned);
		for (const {name, text = null, extra = {}} of rows) if (typeof text === 'string') next = applyCardFromText(next, name, text, {explicitExtra: extra}).index;
		identify(next);
		return next;
	};
	const available = (wanted, text, names) => {
		const taken = new Set(names.map(n => n.normalize('NFC').toLowerCase()));
		if (isNewNoteFile(wanted) && !taken.has(String(wanted || '').normalize('NFC').toLowerCase()) && !(store.ascii && /[^\x00-\x7f]/.test(wanted))) return wanted;
		if (typeof wanted === 'string' && wanted.includes('/') && isMarkdownNote(wanted)) {
			const prefix = wanted.slice(0, wanted.lastIndexOf('/') + 1);
			const leafWanted = wanted.slice(prefix.length);
			const foldedPrefix = prefix.normalize('NFC').toLowerCase();
			const siblingPool = names.filter(n => n.normalize('NFC').toLowerCase().startsWith(foldedPrefix)).map(n => n.slice(prefix.length));
			return prefix + noteFileName('# ' + leafWanted.replace(/\.md$/i, '') + '\n', siblingPool, {ascii: store.ascii});
		}
		if (isCodeFile(wanted)) { const name = codeFileName(wanted, names, {ascii: store.ascii}); if (name) return name; }
		return noteFileName(text, names, {ascii: store.ascii});
	};
	const availableHere = async (wanted, text, names) => {
		let locked = new Set(), name = available(wanted, text, names);
		try { locked = new Set((await readSyncStateBytes(store)).state.lockedFiles || []); } catch (_) {}
		while (locked.size && locked.has(await sha256(name))) name = available(wanted, text, names = [...names, name]);
		return name;
	};
	const withSyncState = async snapshot => {
		try { snapshot.syncState = (await readSyncStateBytes(store)).state; }
		catch (_) { snapshot.syncState = null; }
		return snapshot;
	};
	const read = async options => {
		let snapshot;
		if (options?.syncState) {
			try { snapshot = await underLease(async lease => withSyncState(await lease.read(options))); }
			catch (error) { if (error?.code !== 'read-only') throw error; }
		}
		snapshot ||= await owner.read(scope, options);
		if (snapshot?.index && !snapshot.pressurePending && !Object.isFrozen(snapshot.index)) identify(snapshot.index);
		return options?.recordings ? {...snapshot, recordings: snapshot.pressurePending ? [] : await recordingCustody.recover({snapshot})} : snapshot;
	};
	const rebuildIndex = (backup, options) => tracked(async () => {
		const lease = await owner.acquire(scope);
		try {
			let snapshot = await lease.rebuildIndex(backup);
			if (snapshot?.index && !snapshot.pressurePending && !Object.isFrozen(snapshot.index)) identify(snapshot.index);
			if (options?.syncState) snapshot = await withSyncState(snapshot);
			return options?.recordings ? {...snapshot, recordings: snapshot.pressurePending ? [] : await recordingCustody.recover({snapshot})} : snapshot;
		}
		finally { await lease.release(); }
	});
	const leaveVault = () => owned(async lease => {
		let renewed;
		const snapshot = await lease.transact(async ({index}) => {
			const {bytes} = await readSyncStateBytes(store);
			renewed = crypto.randomUUID().replace(/-/g, '');
			index.folderDeviceId = renewed;
			return {kind: 'sync-leave', index, writes: [await syncStateWrite({}, bytes)]};
		}, {brief: true});
		deviceId = renewed;
		return snapshot;
	});
	const checkMetadataTouches = (base, wanted, index, touches) => {
		for (const row of touches) {
			const file = Object.keys(base.notes).find(file => base.notes[file].id === row.id);
			if (!file || index.notes[file]?.id !== row.id || wanted.notes[file]?.id !== row.id) throw fail('changed', 'This note moved before its choice was saved.');
			const before = noteControlGroups(base.notes[file]), after = noteControlGroups(wanted.notes[file]), fresh = noteControlGroups(index.notes[file]);
			for (const group of row.groups) if (canonicalJSON(fresh[group]) !== canonicalJSON(before[group]) && canonicalJSON(fresh[group]) !== canonicalJSON(after[group])) throw fail('changed', 'This choice changed in another page. Open the cards again.');
		}
	};
	const metadata = (base, wanted, {touches = [], guard, writeFrontMatter, skipFiles = null} = {}) => {
		if (store.externalVault || !writeFrontMatter) {
			return tracked(() => owner.transact(scope, ({index}) => {
				checkMetadataTouches(base, wanted, index, touches);
				return {kind: 'metadata', index: applyMetadata(base, wanted, index), controlTouches: touches};
			}, {admissionGuard: guard}));
		}
		return underLease(async lease => {
			const rewrittenTexts = {};
			const snapshot = await lease.transact(async ({index, readBodies}) => {
				checkMetadataTouches(base, wanted, index, touches);
				let next = applyMetadata(base, wanted, index);
				const skip = skipFiles ? new Set(skipFiles) : null;
				const changedFiles = Object.keys(next.notes).filter(file => {
					if (!isMarkdownNote(file) || skip?.has(file)) return false;
					const b = index.notes[file], a = next.notes[file];
					if (!b || !a || a.trashed) return false;
					return (b.pinned === true) !== (a.pinned === true) || (b.colour || '') !== (a.colour || '') ||
						(b.category || '') !== (a.category || '') || (b.archived === true) !== (a.archived === true) ||
						(b.order || '') !== (a.order || '');
				});
				if (!changedFiles.length) return {kind: 'metadata', index: next, controlTouches: touches};
				const bodies = await readBodies(changedFiles), writes = [], canonical = [], now = clock();
				for (const file of changedFiles) {
					const priorBytes = bodies.get(file);
					if (!priorBytes) continue;
					let priorText; try { priorText = decode(priorBytes); } catch (_) { continue; }
					const nextText = projectEntryToText(priorText, index.notes[file], next.notes[file]);
					if (nextText === priorText) continue;
					rewrittenTexts[file] = nextText;
					const priorDigest = await sha256(priorBytes), nextBytes = exactBytes(nextText), nextDigest = await sha256(nextBytes);
					const entry = next.notes[file], mPath = 'history/' + manifestName(entry.id);
					if (entry.canonicalHistory && await store.read(mPath) != null) {
						const planned = await planCanonicalChange(next, {file, current: priorText, next: nextText, operation: 'notes.controls', now});
						writes.push({file, bytes: nextBytes, expectedDigest: priorDigest}, ...planned.writes);
						canonical.push(...planned.canonical);
					} else {
						next.notes[file] = inheritJSON({...entry, revision: 'sha256:' + nextDigest, modified: now}, entry);
						writes.push({file, bytes: nextBytes, expectedDigest: priorDigest});
					}
					if (store.externalVault) { vaultSeenStamps.delete(file); vaultSeenRevs.set(file, 'sha256:' + nextDigest); }
				}
				return {kind: 'metadata', index: next, controlTouches: touches, ...(writes.length ? {writes} : {}), ...(canonical.length ? {canonical} : {})};
			}, {admissionGuard: guard});
			return Object.keys(rewrittenTexts).length ? {...snapshot, rewrittenTexts} : snapshot;
		});
	};
	const controls = ({file, id, fields, expected, undo}, {signal, app = false, guard = () => {}, canonical, sourceGuard, sourceInverseGuard, inverseGuard, writeFrontMatter} = {}) => underLease(async lease => {
		const active = () => { checkByteAbort(signal); guard(); };
		const history = createHistoryPreparation({signal});
		await prepareMutation(active);
		let beforeValues, nextText, act = null, replayed = false, receiptValues = null;
		const runControlsTransact = () => lease.transact(({index, bodies}) => prepareMutation(async () => {
			active();
			if (!isNoteFile(file) || !Object.hasOwn(index.notes, file) || index.notes[file].id !== id || !bodies.has(file)) throw fail('notes_target_missing', 'This note is no longer in the folder.');
			const previousEntry = index.notes[file], priorText = decode(bodies.get(file)), now = clock();
			beforeValues = noteControlValues(index, file, priorText);
			const context = await canonicalOptions({canonical: {...canonical, operation: undo ? 'notes.undo' : 'notes.set'}}), requestDigest = await sha256(JSON.stringify(undo ? {undo} : fields)); active();
			const callerOwner = await sha256(JSON.stringify([canonical?.principal || '', canonical?.transport || 'platform', context.author.kind])); active();
			if (context.author.kind === 'agent' && (expected?.ownerEpoch !== owner.incarnation || expected?.writer !== index.folderDeviceId)) throw fail('notes_read_required', 'Read this note again in the current Notes store before changing or undoing its controls.');
			let priorManifest, past;
			const loadPast = async () => {
				if (past) return past;
				priorManifest = await store.read('history/' + manifestName(id)); active();
				try { past = history.parseManifest(priorManifest, {noteId: id, now}); }
				catch (_) { throw fail('notes_history_unavailable', 'This note has unreadable history. Its source and choices were kept.'); }
				const source = history.readCanonical(past, priorText);
				if (previousEntry.canonicalHistory !== source.ledger.sha256) throw fail('notes_history_unavailable', 'The note identity does not prove this history.');
				return past;
			};
			if (context.requestScope) {
				const prior = (await loadPast()).versions.find(version => version.controls?.requestScope === context.requestScope);
				if (prior) {
					if (prior.controls.owner !== callerOwner || prior.controls.requestDigest !== requestDigest) throw fail('notes_request_conflict', 'This request already names different choices.');
					act = controlsAct(id, prior); nextText = priorText; replayed = true; receiptValues = prior.controls; return {index};
				}
			}
			let target = null, appended = null;
			if (undo) {
				const versions = (await loadPast()).versions, byAct = new Map(versions.filter(row => row.controls).map(row => [row.controls.id, row.controls]));
				target = byAct.get(undo);
				if (!target) throw fail('notes_act_unavailable', 'This Notes act is no longer in retained history.');
				if (target.owner !== callerOwner || target.author.kind !== context.author.kind) throw fail('notes_act_not_owned', 'Only the caller that made this Notes act can undo it.');
				await inverseGuard?.(target); active();
				const activeActs = new Set();
				const toggle = key => { for (let left = versions.length; key && left--; key = byAct.get(key)?.reverses) activeActs.has(key) ? activeActs.delete(key) : activeActs.add(key); };
				for (const row of versions) if (row.controls) { activeActs.add(row.controls.id); if (row.controls.reverses) toggle(row.controls.reverses); }
				if (!activeActs.has(undo)) throw fail('notes_act_inactive', 'This Notes act is already undone.');
				const descends = row => { for (let key = row.id, left = versions.length; key && left--; key = byAct.get(key)?.reverses) if (key === undo) return true; return false; };
				const groups = noteControlGroups(previousEntry);
				for (const [group, effect] of Object.entries(target.groups)) {
					let latest = effect;
					for (const row of versions) if (row.controls?.groups[group] && descends(row.controls)) latest = row.controls.groups[group];
					if ((previousEntry.controlVersions?.[group] || 0) !== latest.version || canonicalJSON(groups[group]) !== canonicalJSON(latest.after)) throw fail('notes_controls_changed', 'A later edit changed one of these choices. Its current value was kept.');
				}
				index = copy(index);
				for (const [group, effect] of Object.entries(target.groups)) {
					for (const key of NOTE_CONTROL_GROUPS[group]) delete index.notes[file][key];
					Object.assign(index.notes[file], copy(effect.before));
				}
				if (target.sourceAct) { await sourceInverseGuard?.(); active(); }
				appended = await history.appendCanonical(past, {text: priorText, ...context, requestDigest, ...(target.sourceAct ? {undo: [target.sourceAct]} : {})}); active();
				nextText = history.readCanonical(appended.manifest).text;
			} else {
				if (context.author.kind === 'agent') {
					if (!expected || expected.id !== id) throw fail('notes_read_required', 'Read this whole current note and its fields before changing them.');
					const groups = noteControlGroups(previousEntry);
					for (const field of Object.keys(fields)) {
						const group = ['archived', 'trashed'].includes(field) ? 'archiveTrash' : field;
						if (group === 'tags') { if (expected.source !== await sha256(priorText)) throw fail('notes_controls_changed', 'The note source changed after it was read.'); active(); continue; }
						if (!Object.hasOwn(NOTE_CONTROL_GROUPS, group) || canonicalJSON(expected.groups?.[group]) !== canonicalJSON(groups[group]) || (expected.versions?.[group] || 0) !== (previousEntry.controlVersions?.[group] || 0)) throw fail('notes_controls_changed', 'These choices changed after the current read. Read again before editing.');
					}
				}
				const planned = setNoteControls(index, file, fields, {text: priorText, app});
				index = planned.index; nextText = planned.text;
			}
			if (writeFrontMatter && !store.externalVault && isMarkdownNote(file) && !index.notes[file].trashed) {
				nextText = projectEntryToText(nextText, previousEntry, index.notes[file]);
			}
			if (nextText !== priorText) await sourceGuard?.(priorText, nextText); active();
			const values = noteControlValues(index, file, nextText), changed = {}, previous = {};
			for (const name of Object.keys(values)) if (!eq(beforeValues[name], values[name])) { changed[name] = values[name]; previous[name] = beforeValues[name]; }
			if (!Object.keys(changed).length && !undo) { nextText = priorText; return {index: inheritJSON({...index, notes: inheritJSON({...index.notes, [file]: previousEntry}, index.notes)}, index)}; }
			if (exactBytes(JSON.stringify({changed, previous})).length > 8192) throw fail('notes_receipt_too_large', 'These choices cannot fit an exact change receipt. Change fewer fields.');
			const content = await sha256(nextText); active();
			if (index.notes[file].trashed && (!previousEntry.trashed || nextText !== priorText)) index = markTrashed(index, file, {digest: content, now});
			if (nextText !== priorText) { index.notes[file] = inheritJSON({...index.notes[file], revision: 'sha256:' + content, modified: now}, index.notes[file]); if (store.externalVault) { vaultSeenStamps.delete(file); vaultSeenRevs.set(file, 'sha256:' + content); } }
			const path = manifestName(id); await loadPast();
			appended ||= await history.appendCanonical(past, {text: nextText, ...context, requestDigest}); active();
			stampNoteControls(previousEntry, index.notes[file], (index.folderGeneration || 0) + 1);
			const beforeGroups = noteControlGroups(previousEntry), afterGroups = noteControlGroups(index.notes[file]), groups = {};
			for (const group of Object.keys(NOTE_CONTROL_GROUPS)) if ((index.notes[file].controlVersions?.[group] || 0) !== (previousEntry.controlVersions?.[group] || 0)) groups[group] = {before: beforeGroups[group], after: afterGroups[group], version: index.notes[file].controlVersions[group]};
			const receipt = {id: 'notes-controls:' + id + ':' + crypto.randomUUID(), owner: callerOwner, author: context.author, requestScope: context.requestScope || null, requestDigest, groups, sourceAct: appended.act?.id || null, changed, previous,
				...(undo ? {reverses: undo} : {}), ...(context.turn_id ? {turn_id: context.turn_id} : {}), ...(context.label !== undefined ? {label: context.label} : {})};
			index.notes[file].canonicalHistory = appended.ledger.sha256;
			const before = await history.recordVersion(appended.manifest, {file, text: priorText, entry: previousEntry, reason: 'save', now}); active();
			const reason = !previousEntry.trashed && index.notes[file].trashed ? 'trash' : previousEntry.trashed && !index.notes[file].trashed ? 'untrash' : 'edit-card';
			const after = await history.recordVersion(history.orderManifest(before.manifest), {file, text: nextText, entry: index.notes[file], reason, now, controls: receipt}); active(); act = controlsAct(id, after.version);
			const byName = new Map([...before.writes, ...after.writes].map(write => [write.name, write]));
			try {
				const readObject = name => byName.has(name) ? byName.get(name).bytes : store.read('history/' + name);
				await history.materialize(before.manifest, before.version.id, readObject);
				await history.materialize(after.manifest, after.version.id, readObject);
			} catch (_) { throw fail('notes_history_unavailable', 'The exact words of this note could not be retained in history.'); }
			active();
			const manifestWrite = byName.get(path); byName.delete(path); byName.set(path, manifestWrite);
			const writes = [];
			for (const [name, write] of byName) {
				const held = name === path ? priorManifest : await store.read('history/' + name); active();
				if (write.immutable && held != null) {
					if (await sha256(held) !== await sha256(write.bytes)) {
						writes.push({file: 'history/' + name, bytes: write.bytes, expectedDigest: await digest(held)});
						active(); continue;
					}
					active(); continue;
				}
				writes.push({file: 'history/' + name, bytes: write.bytes, expectedDigest: await digest(held)}); active();
			}
			if (nextText !== priorText) writes.push({file, bytes: exactBytes(nextText), expectedDigest: await sha256(priorText), requires: 'history/' + path});
			active();
			return {kind: 'note-controls', index, writes, canonical: [canonicalProof(file, id, appended.ledger)], historyPreparation: history};
		}), {bodies: [file], admissionGuard: () => prepareMutation(active)});
		let snapshot;
		try { snapshot = await runControlsTransact(); }
		catch (error) {
			if (!['notes_history_unavailable', 'corrupt'].includes(error?.code) || (error?.code === 'notes_history_unavailable' && error?.cause) || canonical?.author?.kind === 'agent' || undo || !await admitHistory(lease, {file, id})) throw error;
			snapshot = await runControlsTransact();
		}
		if (snapshot.dropped?.length || snapshot.kept?.length || snapshot.index.notes[file]?.id !== id) throw fail('notes_changed', 'This note changed while its controls were written.');
		const values = noteControlValues(snapshot.index, file, nextText), changed = {}, previous = {};
		for (const name of Object.keys(values)) if (!eq(beforeValues[name], values[name])) { changed[name] = values[name]; previous[name] = beforeValues[name]; }
		return {...snapshot, file, text: nextText, changed: receiptValues?.changed || changed, previous: receiptValues?.previous || previous, act, replayed, controls: {...noteControlsSnapshot(snapshot.index, file, nextText), ownerEpoch: owner.incarnation}};
	});
	const controlsUndo = (target, options) => controls(target, options);
	const reminderChange = (targets, change, now = clock()) => tracked(() => owner.transact(scope, ({index}) => ({kind: 'reminder', index: changeReminders(index, targets, change, now), controlTouches: targets.map(target => ({id: target.id, groups: ['reminder']}))})));
	const reminderActions = actions => tracked(() => owner.transact(scope, ({index}) => ({kind: 'reminder-actions', index: applyReminderActions(index, actions)})));
	const canonicalAuthor = () => ({kind: 'human', id: deviceId || 'notes-local'});
	const canonicalOptions = async options => {
		const value = options?.canonical || {};
		return {...value, transport: value.transport === 'webmcp' ? 'webmcp' : 'platform', author: value.author || canonicalAuthor(), now: value.now ?? clock(),
			...(value.requestId ? {requestScope: await sha256(JSON.stringify([value.principal || '', value.transport || 'platform', value.requestId]))} : {})};
	};
	let historyAsideSeq = 0;
	const setAsideHistoryBytes = async (prefix, ext, bytes) => {
		if (bytes == null || bytes.length === 0) return null;
		let target;
		do { target = `${prefix}-${clock()}-${++historyAsideSeq}${ext}`; }
		while (await store.read(target) != null);
		admissionGuard?.();
		await store.write(target, bytes);
		return target;
	};
	const historyWrites = async (recorded, {entry, prior, history}) => {
		const path = manifestName(entry.id), rows = new Map(recorded.writes.map(row => [row.name, row]));
		rows.set(path, history ? history.writeManifest(recorded.manifest) : {name: path, bytes: exactBytes(serializeManifest(recorded.manifest))});
		const writes = [];
		for (const [name, row] of rows) {
			const held = name === path && prior != null ? prior : await store.read('history/' + name);
			if (name === path && prior == null && held != null) await setAsideHistoryBytes('.rapier-history.damaged', '.json', held);
			if (row.immutable && held != null) {
				if (!sameBytes(held, row.bytes)) {
					writes.push({file: 'history/' + name, bytes: row.bytes, expectedDigest: await digest(held)});
				}
				continue;
			}
			writes.push({file: 'history/' + name, bytes: row.bytes, expectedDigest: await digest(held)});
		}
		const readObject = name => rows.has(name) ? rows.get(name).bytes : store.read('history/' + name);
		try {
			await (history ? history.materialize(recorded.manifest, recorded.version.id, readObject) : materialize(recorded.manifest, recorded.version.id, readObject));
		} catch (_) {
			throw fail('notes_history_unavailable', 'The current checkpoint does not hold these words.');
		}
		return writes;
	};
	const canonicalWrites = async (manifest, {file, text, entry, prior, now, reason = 'save', restoredFrom, history}) => {
		const details = {file, text, entry, reason, now, ...(restoredFrom === undefined ? {} : {restoredFrom})};
		if (reason === 'restore') await checkVersionMedia(manifest, restoredFrom, text, {names: mediaNames(manifest.file || ''), digest: path => storedFileDigest(store, path)});
		const recorded = history ? await history.recordVersion(manifest, details) : await recordVersion(manifest, details);
		return historyWrites(recorded, {entry, prior, history});
	};
	const canonicalProof = (file, id, ledger) => ({file, id, history: 'history/' + manifestName(id), ledger: ledger.sha256});
	const planCanonicalChange = async (index, {file, current, next, operation, now = clock(), wholeReferences = false}) => {
		const entry = index.notes[file], path = 'history/' + manifestName(entry.id), prior = await store.read(path);
		if (prior == null) throw fail('notes_history_unavailable', 'This note has no canonical history. Its bytes were kept.');
		const proved = parseCanonical(prior, {noteId: entry.id, now, text: current});
		if (proved.ledger.sha256 !== entry.canonicalHistory) throw fail('notes_history_unavailable', 'The note identity does not prove this history.');
		if (operation === 'notes.sync.merge') wroteOver(entry.id, proved.ledger.head.sha256, proved.ledger.sha256);
		const appended = appendCanonical(proved.manifest, {text: next, metadata: proved.metadata, author: canonicalAuthor(), operation, now,
			...(wholeReferences ? {spans: source => scanLinks(source).flatMap(row => row.definition
				? [[row.start, row.end], [row.definition.start, row.definition.end]] : [[row.start, row.end]])} : {})});
		const source = exactBytes(appended.text ?? next), nextSha = await sha256(source);
		if (operation !== 'notes.controls') {
			const applied = applyCardFromText(index, file, appended.text ?? next, {priorText: current, vault: store.externalVault});
			if (applied.changed) { index.sections = applied.index.sections; index.notes[file] = applied.index.notes[file]; }
		}
		index.notes[file] = inheritJSON({...index.notes[file], revision: 'sha256:' + nextSha, modified: now, canonicalHistory: appended.ledger.sha256}, index.notes[file]);
		if (store.externalVault) { vaultSeenStamps.delete(file); vaultSeenRevs.set(file, 'sha256:' + nextSha); }
		const writes = await canonicalWrites(appended.manifest, {file, text: next, entry: index.notes[file], prior, now, reason: 'merge'});
		return {writes, canonical: [canonicalProof(file, entry.id, appended.ledger)]};
	};
	const readCanonicalOwned = async (lease, {file, id, checkpoint = false}, history = createHistoryPreparation()) => {
		const snapshot = await lease.readNote?.(file) || await lease.read({bodies: [file]});
		if (!snapshot.index.notes[file] || id && snapshot.index.notes[file].id !== id || !snapshot.bodies.has(file)) throw fail('notes_changed', 'This note moved or changed.');
		id = snapshot.index.notes[file].id;
		const indexBytes = await store.read(NOTES_INDEX_FILE);
		const liveIndex = indexBytes != null && snapshot.indexBytes && sameBytes(indexBytes, snapshot.indexBytes) ? snapshot.index : parseIndex(indexBytes == null ? null : decodeIndex(indexBytes));
		if (liveIndex.notes[file]?.id !== id || liveIndex.notes[file]?.canonicalHistory !== snapshot.index.notes[file].canonicalHistory) throw fail('notes_changed', 'The note identity changed while it was read.');
		const body = snapshot.bodies.get(file), path = 'history/' + manifestName(id);
		let bytes;
		try { bytes = await store.read(path); }
		catch (cause) { throw Object.assign(fail('notes_history_unavailable', 'The canonical history could not be read. Its original bytes were kept.'), {cause}); }
		if (bytes == null) throw fail('notes_history_unavailable', 'This note has no canonical history. Its original bytes were kept.');
		const text = decode(body), proved = history.parseCanonical(bytes, {noteId: id, now: clock(), text});
		if (checkpoint && proved.manifest.current) {
			let held;
			try {
				held = await history.materialize(proved.manifest, proved.manifest.current, async name => {
					try { return await store.read('history/' + name); }
					catch (ioErr) { throw Object.assign(new Error('history object io'), {ioCause: ioErr}); }
				});
			} catch (matErr) {
				if (matErr?.ioCause) throw Object.assign(fail('notes_history_unavailable', 'The canonical history could not be read. Its original bytes were kept.'), {cause: matErr.ioCause});
				throw fail('notes_history_unavailable', 'The current checkpoint does not hold these words.');
			}
			if (held.hash !== proved.ledger.head.sha256) throw fail('notes_history_unavailable', 'The current checkpoint does not hold these words.');
		}
		if (snapshot.index.notes[file].canonicalHistory !== proved.ledger.sha256) throw fail('notes_history_unavailable', 'The note identity does not prove this history.');
		if (!sameBytes(await store.read(file), body) || !sameBytes(await store.read(path), bytes) || !sameBytes(await store.read(NOTES_INDEX_FILE), indexBytes) || await store.read(OWNER_JOURNAL_FILE) != null) throw fail('notes_changed', 'The note changed while its history was read.');
		return {...snapshot, file, id, text, digest: proved.ledger.head.sha256, ledger: proved.ledger, metadata: proved.metadata, documentAuthority: proved.ledger.documentAuthority};
	};
	const admitHistory = async (lease, {file, id, checkCheckpoint = false}) => {
		let admitted = false;
		await lease.transact(({index, readBodies}) => prepareMutation(async () => {
			let targetFile = file;
			if ((!targetFile || !index.notes[targetFile]) && id) {
				const matches = Object.keys(index.notes).filter(n => index.notes[n].id === id);
				if (matches.length === 1) targetFile = matches[0];
			}
			const entry = targetFile ? index.notes[targetFile] : null;
			if (!entry || id && entry.id !== id) return {index};
			const bodyBytes = (await readBodies([targetFile])).get(targetFile);
			if (bodyBytes == null) return {index};
			const now = clock(), mPath = 'history/' + manifestName(entry.id), prior = await store.read(mPath);
			let text = null, past = null; try { text = decode(bodyBytes); } catch (error) { if (prior == null) throw error; }
			const known = {filename: leafFilename(targetFile), docKind: isCodeFile(targetFile) ? 'code' : 'markdown'};
			const holds = async read => !read.manifest.current || (await materialize(read.manifest, read.manifest.current, name => store.read('history/' + name))).hash === read.ledger.head.sha256;
			const published = async (ledger, digest, writes = []) => {
				admitted = true;
				return {kind: 'admit', index: inheritJSON({...index, notes: inheritJSON({...index.notes, [targetFile]: inheritJSON({...entry, canonicalHistory: ledger.sha256, revision: 'sha256:' + digest}, entry)}, index.notes)}, index), writes, canonical: [canonicalProof(targetFile, entry.id, ledger)]};
			};
			if (prior != null) {
				try {
					const proved = parseCanonical(prior, {noteId: entry.id, now, text: text ?? undefined});
					if (text !== null && (!checkCheckpoint || await holds(proved))) return entry.canonicalHistory === proved.ledger.sha256 ? {index} : await published(proved.ledger, await sha256(bodyBytes));
				} catch (_) {}
				const hasKeptConflict = Object.values(index.notes).some(n => n?.keptFrom?.file === targetFile);
				if (hasKeptConflict && entry.canonicalHistory && !store.externalVault) {
					try {
						const rawManifest = parseManifest(prior, {noteId: entry.id, now});
						if (rawManifest?.canonical?.sha256 === entry.canonicalHistory && (!rawManifest.current || await materialize(rawManifest, rawManifest.current, name => store.read('history/' + name)))) return {index};
					} catch (_) {}
				}
				try { past = parseCanonical(prior, {noteId: entry.id, now}); } catch (_) {}
				const whole = past && !store.externalVault && entry.canonicalHistory === past.ledger.sha256 ? exactBytes(past.text) : null;
				if (whole && whole.length > bodyBytes.length && sameBytes(whole.subarray(0, bodyBytes.length), bodyBytes))
					return await published(past.ledger, past.ledger.head.sha256, [{file: targetFile, bytes: whole, expectedDigest: await sha256(bodyBytes)}]);
				if (text === null) decode(bodyBytes);
			}
			const began = freshCanonical(parseManifest(null, {noteId: entry.id, now}), known), act = {text, author: canonicalAuthor(), operation: 'notes.admit', now};
			const write = async manifest => {
				const result = appendCanonical(manifest, act), next = {...entry, canonicalHistory: result.ledger.sha256, revision: 'sha256:' + await sha256(bodyBytes)};
				return {ledger: result.ledger, writes: await canonicalWrites(result.manifest, {file: targetFile, text, entry: next, prior, now})};
			};
			let made = null;
			if (past) try { made = await write(past.manifest); } catch (_) {}
			if (!made && prior != null) await setAsideHistoryBytes('.rapier-history.damaged', '.json', prior);
			made ||= await write(began);
			return await published(made.ledger, await sha256(bodyBytes), made.writes);
		}));
		return admitted;
	};
	const checkEditorInverse = async ({file, id, text, ledger, inverse}) => {
		const history = createHistoryPreparation();
		ledger = history.captureLedger(ledger, text); inverse = copy(inverse);
		return underLease(async lease => {
			const current = await readCanonicalOwned(lease, {file, id}, history);
			const manifest = history.parseManifest(await store.read('history/' + manifestName(current.id)), {noteId: current.id, now: clock()});
			history.carryCanonical(manifest, ledger, text);
			if (isCodeFile(file)) return true;
			const original = copy(inverse.splices), mapping = new Map();
			if (inverse.redo) {
				const undone = ledger.records.findLast(row => row.transaction.operation === 'history.undo' && row.transaction.reverts === inverse.subject);
				if (undone) inverse.splices = undone.splices.toReversed().map(row => ({pos: row.pos, removed: row.inserted, inserted: row.removed}));
			}
			const media = {inverse, names: mediaNames(file), digest: path => storedFileDigest(store, path), relocate: inverseMediaRelocations(file)};
			await checkInverseMedia(manifest, ledger, {...media, recover: async (path, content) => {
				const folder = path.slice(0, path.lastIndexOf('/') + 1), kept = folder + 'sync-' + content + (/\.[a-z0-9]{1,24}$/i.exec(path)?.[0] || '');
				const own = (await store.read(NOTES_INDEX_FILE).then(raw => raw && parseIndex(decode(raw)))).notes[file]?.files, near = own ? own + '/' : folder;
				const rank = candidate => candidate === kept ? 0 : candidate.startsWith(folder) ? 1 : candidate.startsWith(near) ? 2 : 3;
				const candidates = (await store.list('files')).filter(candidate => candidate !== path && isFilePath(candidate)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
				for (const candidate of candidates) if (await storedFileDigest(store, candidate) === content) { mapping.set(path, candidate); return content; }
				const recovered = await recordingCustody.restoreOriginal(lease, current, current.id, content, path);
				if (recovered) { mapping.set(path, recovered.path); return content; }
				return null;
			}});
			if (mapping.size) inverse.splices = inverse.splices.map(row => ({...row,
				inserted: relinkFiles(row.inserted, file, mapping)}));
			await checkInverseMedia(manifest, ledger, {...media, inverse});
			return eq(original, inverse.splices) ? true : {splices: inverse.splices};
		});
	};
	const readCanonicalNote = async target => {
		try {
			return await underLease(async lease => {
				try { return await readCanonicalOwned(lease, target); }
				catch (error) { if (target?.checkpoint || !['notes_history_unavailable', 'corrupt'].includes(error?.code) || (error?.code === 'notes_history_unavailable' && error?.cause) || !await admitHistory(lease, target)) throw error; return readCanonicalOwned(lease, target); }
			});
		}
		catch (error) { if (error?.code !== 'read-only') throw error; return readCanonicalOwned({read: options => owner.read(scope, options)}, target); }
	};
	const createOwned = async (lease, text, wanted, extra = {}, request, media = null, options = {}) => {
		const active = async () => { checkByteAbort(options.signal); await options.guard?.(); checkByteAbort(options.signal); };
		let file, result;
		const snapshot = await lease.transact(({index, files}) => prepareMutation(async () => {
			await active();
			const context = await canonicalOptions(options), requestDigest = await sha256(JSON.stringify({text, wanted}));
			const kept = request && Object.keys(index.notes).find(name => index.notes[name].createdByRequest === request);
			if (kept) {
				file = kept;
				const bytes = await store.read('history/' + manifestName(index.notes[file].id));
				const manifest = parseManifest(bytes, {noteId: index.notes[file].id, now: clock()});
				result = appendCanonical(manifest, {text, ...context, requestDigest});
				if (!result.replayed && !result.unchanged) throw fail('notes_request_conflict', 'The creation request names different words.');
				return {index};
			}
			file = await availableHere(wanted, text, files);
			const now = clock(), next = createEntry(media ? reviveMedia(index, media.path, media.digest) : index, file, inheritJSON({created: now, modified: now, ...extra, ...(request ? {createdByRequest: request} : {})}, extra), text);
			const id = next.notes[file].id, manifest = freshCanonical(parseManifest(null, {noteId: id, now}), {filename: leafFilename(file), docKind: isCodeFile(file) ? 'code' : 'markdown'});
			result = appendCanonical(manifest, {text, ...context, requestDigest});
			const createdSha = await sha256(text);
			next.notes[file].canonicalHistory = result.ledger.sha256;
			next.notes[file].revision = 'sha256:' + createdSha;
			if (store.externalVault) { vaultSeenStamps.delete(file); vaultSeenRevs.set(file, 'sha256:' + createdSha); }
			const writes = await canonicalWrites(result.manifest, {file, text, entry: next.notes[file], prior: null, now});
			await active();
			return {kind: 'canonical-create', index: next, writes: [{file, bytes: exactBytes(text), createOnly: true}, ...writes], canonical: [canonicalProof(file, id, result.ledger)]};
		}), {admissionGuard: () => prepareMutation(active), ordinaryCreate: !request && !media});
		const proved = await readCanonicalOwned(lease, {file, id: snapshot.index.notes[file]?.id, checkpoint: true});
		return {...snapshot, file, id: proved.id, text: proved.text, digest: proved.digest, ledger: proved.ledger, act: result.act, replayed: !!result.replayed};
	};
	const create = (text, wanted, extra = {}, request, options) => underLease(lease => createOwned(lease, text, wanted, extra, request, null, options));
	const createPulledBatch = (items, options = {}) => owned(async lease => {
		if (!Array.isArray(items) || !items.length) return lease.read();
		const active = async () => { checkByteAbort(options.signal); await options.guard?.(); checkByteAbort(options.signal); };
		const history = createHistoryPreparation({signal: options.signal});
		const createdFiles = [];
		const snapshot = await lease.transact(({index, files}) => prepareMutation(async () => {
			await active();
			const context = await canonicalOptions({...options, canonical: {...options.canonical, operation: 'notes.sync.pull'}});
			const now = clock(), taken = files.slice(), takenFolded = new Set(files.map(n => n.normalize('NFC').toLowerCase())), rows = [];
			for (const item of items) {
				const wanted = item.name, folded = typeof wanted === 'string' ? wanted.normalize('NFC').toLowerCase() : '';
				const file = isNewNoteFile(wanted) && !takenFolded.has(folded) && !(store.ascii && /[^\x00-\x7f]/.test(wanted)) ? wanted : available(wanted, item.text, taken);
				if (file !== wanted) throw fail('taken', wanted);
				taken.push(file);
				takenFolded.add(folded);
				createdFiles.push(file);
				const extra = item.extra || {};
				rows.push({name: file, text: item.text, extra: inheritJSON({created: now, modified: now, ...extra}, extra)});
			}
			const next = createEntries(index, rows), writesMap = new Map(), canonical = await mapImportBatch(rows, async row => {
				const file = row.name, text = row.text, id = next.notes[file].id;
				const requestDigest = context.requestScope ? await sha256(JSON.stringify({text, wanted: file})) : null;
				const manifest = history.freshCanonical(history.parseManifest(null, {noteId: id, now}), {filename: leafFilename(file), docKind: isCodeFile(file) ? 'code' : 'markdown'});
				const result = await history.appendCanonical(manifest, {text, ...context, requestDigest});
				const bodyBytes = exactBytes(text);
				const bodySha = text === result.text ? result.ledger.head.sha256 : await sha256(bodyBytes);
				next.notes[file].canonicalHistory = result.ledger.sha256;
				next.notes[file].revision = 'sha256:' + bodySha;
				writesMap.set(file, {file, bytes: bodyBytes, createOnly: true});
				for (const hw of await canonicalWrites(result.manifest, {file, text, entry: next.notes[file], prior: null, now, history})) writesMap.set(hw.file, hw);
				return canonicalProof(file, id, result.ledger);
			});
			await active();
			return {kind: 'canonical-create', index: next, writes: [...writesMap.values()], canonical, historyPreparation: history};
		}), {admissionGuard: () => prepareMutation(active)});
		if (snapshot.dropped?.length) throw fail('changed', snapshot.dropped[0]);
		return {...snapshot, createdFiles};
	});
	const receiveOverTrash = ({file, id, expectedDigest, text}, {guard} = {}) => owned(async (lease) => {
		await readCanonicalOwned(lease, {file, id});
		let kept;
		const result = await lease.transact(async ({index, files, bodies}) => {
			await guard?.();
			const body = bodies.get(file), entry = index.notes[file], current = decode(body), now = clock();
			if (entry?.id !== id || entry.trashed !== true || await digest(body) !== expectedDigest) throw fail('changed', 'The note in Trash changed. Its words were kept.');
			kept = keptFileName(file, files, {ascii: store.ascii});
			const path = 'history/' + manifestName(id), prior = await store.read(path), proved = parseCanonical(prior, {noteId: id, text: current, now});
			if (proved.ledger.sha256 !== entry.canonicalHistory) throw fail('notes_history_unavailable', 'The note in Trash does not prove its history.');
			const retained = appendCanonical(proved.manifest, {text: current, metadata: {...proved.metadata, filename: leafFilename(kept)}, author: canonicalAuthor(), operation: 'notes.rename.links', now});
			index.notes[kept] = inheritJSON({...entry, canonicalHistory: retained.ledger.sha256}, entry); delete index.notes[file];
			const next = createEntry(index, file, {created: now, modified: now}, text), freshId = next.notes[file].id;
			const arrived = appendCanonical(freshCanonical(parseManifest(null, {noteId: freshId, now}), {filename: leafFilename(file), docKind: isCodeFile(file) ? 'code' : 'markdown'}),
				{text, author: canonicalAuthor(), operation: 'notes.sync.pull', now});
			next.notes[file].canonicalHistory = arrived.ledger.sha256; next.notes[file].revision = 'sha256:' + await sha256(exactBytes(text));
			const writes = [{file: kept, bytes: body, createOnly: true}, {file, bytes: exactBytes(text), expectedDigest, requires: kept}];
			for (const row of [...await canonicalWrites(retained.manifest, {file: kept, text: current, entry: next.notes[kept], prior, now, reason: 'rename'}),
				...await canonicalWrites(arrived.manifest, {file, text, entry: next.notes[file], prior: null, now})]) writes.push({...row, requires: kept});
			return {kind: 'sync-recreate', index: next, writes, canonical: [canonicalProof(kept, id, retained.ledger), canonicalProof(file, freshId, arrived.ledger)]};
		}, {bodies: [file], admissionGuard: guard});
		if (result.dropped?.length) throw fail('changed', 'The recreated note could not finish. Both originals were kept.');
		return {...result, file, kept};
	});
	const createShared = (entry, blob) => underLease(async lease => {
		if (!entry || typeof entry.id !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(entry.id) ||
			typeof entry.name !== 'string' || typeof entry.mime !== 'string' || entry.caption !== undefined && typeof entry.caption !== 'string' || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
			!/^[a-f0-9]{64}$/.test(entry.digest) || !(blob instanceof Blob) || blob.size !== entry.size)
			throw fail('share', 'The shared file has no complete byte receipt. Its staged original was kept.');
		const textFile = entry.mime.startsWith('text/'), image = entry.mime.startsWith('image/'), caption = entry.caption || '';
		if (!textFile && !image && entry.mime !== 'application/pdf' && entry.mime !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
			throw fail('share', 'This shared file type cannot be opened as a note. Its staged original was kept.');
		const request = 'native-share:' + entry.id, before = await lease.read();
		const kept = Object.keys(before.index.notes).find(file => before.index.notes[file].createdByRequest === request);
		if (kept) {
			if (before.index.notes[kept].sharedDigest !== entry.digest) throw fail('share', 'This shared item changed after it was kept. Both copies were kept.');
			return {...before, file: kept};
		}
		const decision = attachmentIntake([{name: entry.name, size: entry.size}], {streaming: store.streamingAttachments === true});
		if (decision.refusal) throw fail('size', decision.refusal);
		if (await digestByteChunks(blobByteChunks(blob), {size: entry.size}) !== entry.digest)
			throw fail('verify', 'The shared file did not arrive whole. Its staged original was kept.');
		const wanted = noteFileName(entry.name.replace(/\.[^.]*$/, ''), [], {ascii: store.ascii});
		let text, media = null, folder = '';
		if (textFile && !caption) text = decode(new Uint8Array(await blob.arrayBuffer()));
		else {
			if (!store.streamingAttachments || typeof store.writeBlob !== 'function') throw fail('storage', 'This folder cannot keep a shared file. Its staged original was kept.');
			const note = await availableHere(wanted, caption, before.files), paths = await store.list('files'), own = noteFolder(note, [], {ascii: store.ascii}), markdown = !isFilePath(noteFilePath(own, entry.name, [], {ascii: store.ascii})), first = markdown ? 'attachments' : own;
			const alone = paths.filter(path => path.startsWith(first + '/')), leaf = noteFilePath(first, entry.name, [], {ascii: store.ascii});
			const again = (markdown || alone.length === 1 && alone[0] === leaf) && await storedFileDigest(store, leaf) === entry.digest;
			if (!markdown) folder = again ? first : (await filePlace(before.index, note, entry.name)).folder;
			media = {path: noteFilePath(folder || first, entry.name, markdown && !again ? paths : [], {ascii: store.ascii}), digest: entry.digest};
			const existing = await storedFileDigest(store, media.path);
			if (existing !== null && existing !== entry.digest) throw fail('collision', 'The shared file destination changed. Both copies were kept.');
			if (existing === null) {
				admissionGuard?.();
				const proof = await store.writeBlob(media.path, blob);
				if (proof.size !== entry.size || proof.digest !== entry.digest) throw fail('verify', 'The shared file copy could not be verified. Its staged original was kept.');
			}
			text = (caption ? caption + '\n\n' : '') + '[' + escapeImageAlt(entry.name.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ')) + '](' + fileHref(note, media.path) + ')\n';
		}
		return createOwned(lease, text, wanted, {sharedDigest: entry.digest, ...(folder ? {files: folder} : {})}, request, media);
	});
	const save = async ({file, id, expectedDigest, expectedLedger, text, ledger, metadata, undo}, options = {}) => {
		const history = createHistoryPreparation({signal: options.signal});
		await prepareMutation(() => {
			if (ledger) ledger = history.captureLedger(ledger, text);
			if (metadata) metadata = copy(metadata);
			if (undo) undo = copy(undo);
			if (Array.isArray(expectedDigest)) expectedDigest = expectedDigest.slice();
			if (Array.isArray(expectedLedger)) expectedLedger = expectedLedger.slice();
			options = {...options, ...(options.canonical ? {canonical: copy(options.canonical)} : {})};
		});
		return underLease(async lease => {
			let destination, result, targetIndex, inputReceipt, copied = false, joined = null, over;
			const active = async () => { checkByteAbort(options.signal); await options.guard?.(); await options.admissionGuard?.(); if (targetIndex) await options.guardTarget?.(targetIndex, destination, id); checkByteAbort(options.signal); };
			await prepareMutation(active);
			const admitted = Array.isArray(expectedDigest) ? expectedDigest : [expectedDigest];
			const expectedLedgers = expectedLedger == null ? [] : Array.isArray(expectedLedger) ? expectedLedger : [expectedLedger];
			const askedId = id, askedText = text;
			const runSaveTransact = () => lease.transact(({index, files, readBodies}) => prepareMutation(async () => {
				id = askedId; text = askedText; destination = undefined; result = undefined; targetIndex = undefined; inputReceipt = undefined; copied = false; joined = null;
				await active();
				const matches = id ? Object.keys(index.notes).filter(name => index.notes[name].id === id) : [];
				const found = matches.length === 1 ? matches[0] : !id && index.notes[file] ? file : null;
				if (!found) throw fail('notes_changed', 'The note identity changed.');
				destination = found; id = index.notes[destination].id;
				targetIndex = index; await active();
				const bodies = await readBodies([destination]), body = bodies.get(destination);
				const prior = await store.read('history/' + manifestName(id));
				if (prior == null) throw fail('notes_history_unavailable', 'This note has no canonical history. Its bytes were kept.');
				let proved = null;
				try { proved = history.parseCanonical(prior, {noteId: id, now: clock(), text: decode(body)}); }
				catch (error) { if (error?.code !== 'notes_history_unavailable' || !/do not agree/.test(error.message) || undo) throw error; }
				const manifest = proved?.manifest;
				const actual = proved ? proved.ledger.head.sha256 : await digest(body);
				if (proved && index.notes[destination].canonicalHistory !== proved.ledger.sha256) throw fail('notes_history_unavailable', 'The note identity does not prove this history.');
				over = proved?.ledger.sha256;
				const begunAgain = proved && ledger && ledger.documentAuthority !== proved.ledger.documentAuthority;
				const context = await canonicalOptions(options), requestDigest = context.requestScope ? await sha256(JSON.stringify({text: text ?? null, base: admitted, metadata: metadata || null, undo: undo || null})) : null;
				let carried = null, carryFault = null;
				if (ledger && proved) {
					try { carried = history.carryCanonical(manifest, ledger, text); }
					catch (error) { if (error?.code !== 'notes_history_unavailable') throw error; carryFault = error; }
				}
				let appended = ledger || !proved ? null : await history.appendCanonical(manifest, {text, metadata, undo, ...context, requestDigest, input: options.input === true});
				if (appended?.replayed) { result = appended; return {index, historyPreparation: history}; }
				const landed = !!carried?.unchanged || !undo && !options.canonical && !expectedLedgers.length && !!appended?.unchanged;
				const inputBefore = inputReceipts.get(id)?.get(proved?.ledger.sha256);
				const ownInput = inputBefore?.incarnation === owner.incarnation ? inputBefore.bases : null;
				const settlesInput = !undo && !options.canonical && (carried?.supersededInput || options.input === true && appended) &&
					ownInput?.some(base => admitted.includes(base.digest) && (!expectedLedgers.length || expectedLedgers.includes(base.ledger)));
				let inverseMedia = !landed && !begunAgain && (ledger || appended) && !isCodeFile(destination) ? await history.checkInverseMedia(manifest || history.parseManifest(prior, {noteId: id, now: clock()}), ledger || appended.ledger, {names: mediaNames(destination), digest: path => storedFileDigest(store, path), relocate: inverseMediaRelocations(destination)}) : manifest?.media;
				await active();
				const stale = !proved || !landed && !settlesInput && (!!carryFault || !admitted.includes(actual) || expectedLedgers.length > 0 && !expectedLedgers.includes(proved.ledger.sha256));
				const stood = stale && proved && !undo && !options.canonical && typeof options.base === 'string' && text !== proved.text && syncedOver.get(id)?.find(row => admitted.includes(row.digest) && (!expectedLedgers.length || expectedLedgers.includes(row.ledger))) ||
					stale && begunAgain && !undo && !options.canonical && text !== proved.text && admitted.includes(proved.ledger.start.sha256) && {digest: proved.ledger.start.sha256, words: proved.ledger.start.text} ||
					stale && proved && !ledger && !undo && !options.canonical && !expectedLedgers.length && text !== proved.text && await beforeSync(proved, admitted);
				const spaced = stale && proved && !undo && !options.canonical && typeof options.base === 'string' && sameButSpacing(options.base, proved.text) && !sameButSpacing(text, proved.text);
				const base = stood?.words ?? options.base, apart = (spaced || stood) && [base, text, proved.text].some(isSigned);
				if (!apart && (spaced || stood && await sha256(base) === stood.digest)) {
					const both = spaced ? {text, conflicts: []} : mergeText(base, text, proved.text, {oursId: 'here', theirsId: 'files'});
					if (!both.conflicts.length) {
						joined = {digest: await sha256(text)}; text = both.text; carried = null; inverseMedia = manifest.media;
						appended = await history.appendCanonical(manifest, {text, ...context, requestDigest, joins: true, input: options.input === true});
					}
				}
				if (stale && !joined) {
					if (options.settleByAncestry === true && !undo && ledger && proved && ledgerSettledBy(proved, ledger, text, admitted)) throw fail('notes_settled', 'The note\u2019s history already holds this window\u2019s saved acts.');
					if (undo || options.canonical || !ledger && expectedLedgers.length) throw fail('notes_changed', 'The note changed since its exact source and history were read.');
					if (proved && ledger && options.left && savedSince(proved.ledger, ledger, options.left)) { result = {ledger: proved.ledger, manifest, unchanged: true}; return {index, historyPreparation: history}; }
					if (proved && (text === proved.text || ledger && sameButSpacing(text, proved.text))) {
						if (text !== proved.text) joined = {digest: await sha256(text)};
						result = {ledger: proved.ledger, manifest, unchanged: true}; return {index, historyPreparation: history};
					}
					const keptName = keptFileName(destination, new Set([...files, ...Object.keys(index.notes)]), {ascii: store.ascii});
					const priorKind = index.notes[destination]?.kind;
					const now = clock(), made = createEntry(index, keptName, {created: now, modified: now, ...(priorKind ? {kind: priorKind} : {}), keptFrom: {file: destination, digest: actual}});
					const keptId = made.notes[keptName].id, start = history.parseManifest(null, {noteId: keptId, now});
					let first = ledger && !begunAgain ? history.adoptCanonical(start, ledger, text)
						: await history.appendCanonical(history.freshCanonical(start, {filename: leafFilename(keptName), docKind: isCodeFile(keptName) ? 'code' : 'markdown'}), {text, ...context, requestDigest});
					if (inverseMedia?.length) first = {...first, manifest: inheritJSON({...first.manifest, media: inverseMedia}, first.manifest)};
					const source = await history.source(text);
					made.notes[keptName].canonicalHistory = first.ledger.sha256;
					made.notes[keptName].revision = 'sha256:' + source.hash;
					const writes = await canonicalWrites(first.manifest, {file: keptName, text, entry: made.notes[keptName], prior: null, now, history});
					await active();
					destination = keptName; id = keptId; result = first; copied = true;
					return {kind: 'canonical-create', index: made, writes: [{file: keptName, bytes: source.bytes, createOnly: true}, ...writes], canonical: [canonicalProof(keptName, keptId, first.ledger)], historyPreparation: history};
				}
				result = carried ?? appended;
				if (options.input === true && result.ledger.records.at(-1)?.transaction.operation === INPUT_OPERATION) {
					const bases = [...(ownInput || [])];
					if (!bases.some(base => base.ledger === proved.ledger.sha256)) bases.push({digest: actual, ledger: proved.ledger.sha256});
					inputReceipt = {id, ledger: result.ledger.sha256, incarnation: owner.incarnation, bases};
				}
				if (inverseMedia !== result.manifest.media) result = {...result, manifest: inheritJSON({...result.manifest, media: inverseMedia}, result.manifest)};
				if (result.unchanged && (!index.notes[destination].trashed || options.keepTrashed)) return {index, historyPreparation: history};
				text = result.text ?? text;
				if (!/[\p{L}\p{N}]/u.test(text) && /[\p{L}\p{N}]/u.test(proved.text) && undidArrival(result.ledger.records, proved.ledger.records.length)) throw fail('notes_emptied', 'An Undo took the words this note came with. They were kept.');
				await options.sourceGuard?.(proved.text, text, proved.metadata); await active();
				const source = await history.source(text), nextDigest = source.hash, now = clock();
				if (index.notes[destination].trashed) index = reviveTrashed(index, destination, nextDigest);
				index = applyCardFromText(index, destination, text, {priorText: proved.text, vault: store.externalVault}).index;
				index.notes[destination] = inheritJSON({...index.notes[destination], revision: 'sha256:' + nextDigest, modified: now, canonicalHistory: result.ledger.sha256}, index.notes[destination]);
				if (store.externalVault) vaultSeenRevs.set(destination, 'sha256:' + nextDigest);
				const writes = await canonicalWrites(result.manifest, {file: destination, text, entry: index.notes[destination], prior, now, reason: options.reason || 'save', restoredFrom: options.restoredFrom, history});
				await active();
				return {kind: 'canonical-save', index, writes: [{file: destination, bytes: source.bytes, expectedDigest: actual}, ...writes], canonical: [canonicalProof(destination, id, result.ledger)], historyPreparation: history};
			}), {bodies: [], ordinarySave: {file, id, expectedDigest: admitted}, admit: () => {
				checkByteAbort(options.signal); options.guard?.();
				if (inputReceipt) {
					let receipts = inputReceipts.get(inputReceipt.id);
					if (!receipts) inputReceipts.set(inputReceipt.id, receipts = new Map());
					receipts.set(inputReceipt.ledger, inputReceipt);
				}
			}, admissionGuard: () => prepareMutation(active)});
			let snapshot;
			try { snapshot = await runSaveTransact(); }
			catch (error) {
				if (!['notes_history_unavailable', 'corrupt'].includes(error?.code) || (error?.code === 'notes_history_unavailable' && error?.cause) || options?.canonical?.author?.kind === 'agent' || undo || ledger) throw error;
				const curBody = await store.read(file);
				if (curBody != null && typeof askedText === 'string' && sameBytes(curBody, exactBytes(askedText))) throw error;
				if (!await admitHistory(lease, {file, id: askedId, checkCheckpoint: true})) throw error;
				if (admitted.length && !options?.canonical) expectedLedgers.length = 0;
				snapshot = await runSaveTransact();
			}
			const proved = await readCanonicalOwned(lease, {file: destination, id, checkpoint: true}, history);
			if (result.replayed) {
				const original = result.ledger.records.find(row => row.transaction.id === result.act?.id);
				const kept = proved.ledger.records.find(row => row.transaction.id === result.act?.id);
				if (proved.ledger.documentAuthority !== result.ledger.documentAuthority || !original || !kept || canonicalJSON(kept) !== canonicalJSON(original)) throw fail('notes_changed', 'The saved act could not be verified.');
			} else if (proved.ledger.sha256 !== result.ledger.sha256) throw fail('notes_changed', 'The saved history could not be verified.');
			if (options.canonical?.operation === 'notes.sync.pull' && !result.unchanged) wroteOver(id, admitted[0], over);
			if (joined) wroteOver(id, joined.digest, proved.ledger.sha256);
			const ownedInput = inputReceipts.get(id)?.get(proved.ledger.sha256);
			if (proved.ledger.records.at(-1)?.transaction.operation !== INPUT_OPERATION || ownedInput?.incarnation !== owner.incarnation) inputReceipts.delete(id);
			else inputReceipts.set(id, new Map([[proved.ledger.sha256, ownedInput]]));
			await recordingCustody.settleRestored(proved, snapshot);
			return {...snapshot, index: proved.index, files: proved.files, generation: proved.generation, readOnly: proved.readOnly,
				file: destination, copied, joined, id, digest: proved.digest, text: proved.text, ledger: proved.ledger, act: result.act, unchanged: !!result.unchanged, replayed: !!result.replayed};
		});
	};
	const putBack = ({file, id, text}) => underLease(async lease => {
		const gone = (await lease.read()).index.missingFiles?.[file]?.entry;
		if (gone?.id !== id || await store.read(file) != null) return false;
		const {ledger} = parseCanonical(await store.read('history/' + manifestName(id)), {noteId: id, now: clock(), text});
		if (ledger.sha256 !== gone.canonicalHistory) return false;
		await store.write(file, exactBytes(text));
		await lease.transact(({index}) => ({kind: 'admit', index: inheritJSON({...index, notes: inheritJSON({...index.notes, [file]: gone}, index.notes)}, index), canonical: [canonicalProof(file, id, ledger)]}), {bodies: []});
		return true;
	});
	const wakeEmptied = async ({file, id}) => {
		const known = (await read()).index.notes[file];
		if (known?.id !== id || !known.canonicalHistory || known.trashed || known.locked) return false;
		const held = await readCanonicalNote({file, id}), [came, undone, ...later] = held.ledger.records;
		if (held.text !== '' || later.length || held.index.notes[file]?.trashed || !broughtWords(came) || undone?.transaction.operation !== 'history.undo' ||
			undone.transaction.reverts !== came.transaction.id || undone.transaction.actor.kind !== 'human' || isSigned(came.splices.map(row => row.inserted).join(''))) return false;
		await save({file, id, expectedDigest: held.digest, expectedLedger: held.ledger.sha256, undo: [undone.transaction.id]}, {canonical: {operation: 'notes.undo'}});
		return true;
	};
	const recordHistory = ({file, id, expectedDigest, reason = 'save', restoredFrom}) => underLease(async lease => {
		if (await store.read('history/' + manifestName(id)) == null) await admitHistory(lease, {file, id});
		const history = createHistoryPreparation(); let recorded;
		const snapshot = await lease.transact(({index, readBodies}) => prepareMutation(async () => {
			const entry = index.notes[file];
			if (!entry || entry.id !== id || reason === 'trash' && !entry.trashed || reason === 'untrash' && entry.trashed)
				throw fail('notes_changed', 'The note changed before its history could be recorded.');
			const body = (await readBodies([file])).get(file), text = decode(body), prior = await store.read('history/' + manifestName(id));
			const proved = history.parseCanonical(prior, {noteId: id, now: clock(), text});
			if (proved.ledger.sha256 !== entry.canonicalHistory || expectedDigest !== undefined && proved.ledger.head.sha256 !== expectedDigest)
				throw fail('notes_changed', 'The note changed before its history could be recorded.');
			recorded = await history.recordVersion(proved.manifest, {file, text, entry, reason, now: clock(), ...(restoredFrom === undefined ? {} : {restoredFrom})});
			if (recorded.unchanged) {
				await history.materialize(recorded.manifest, recorded.version.id, name => store.read('history/' + name));
				return {index};
			}
			const writes = await historyWrites(recorded, {entry, prior, history});
			return {kind: 'history-checkpoint', index, writes, canonical: [canonicalProof(file, id, proved.ledger)], historyPreparation: history};
		}), {bodies: []});
		if (snapshot.dropped?.length) throw fail('notes_changed', 'The note history changed before its checkpoint could be recorded.');
		await readCanonicalOwned(lease, {file, id, checkpoint: true}, history);
		return {...snapshot, version: recorded.version, unchanged: recorded.unchanged};
	});
	const setAsideToHistory = ({file, id}) => underLease(async lease => {
		const texts = []; for (const name of (await store.list()).filter(name => /^\.rapier-owner\.damaged/.test(name))) texts.push(...journalTexts(await store.read(name), file, id)); if (!texts.length) return null;
		if (await store.read('history/' + manifestName(id)) == null) await admitHistory(lease, {file, id});
		const history = createHistoryPreparation(); let made = false;
		const snapshot = await lease.transact(({index, readBodies}) => prepareMutation(async () => {
			const entry = index.notes[file]; if (entry?.id !== id) return {index};
			const text = decode((await readBodies([file])).get(file)), prior = await store.read('history/' + manifestName(id)), proved = history.parseCanonical(prior, {noteId: id, now: clock(), text}), writes = [];
			let {manifest} = proved;
			for (const words of [...new Set(texts)]) if (words !== text && !Object.hasOwn(manifest.objects, await sha256(words))) { const recorded = await history.recordVersion(manifest, {file, text: words, entry, reason: 'save', now: clock()}); ({manifest} = recorded); writes.push(...recorded.writes); made = true; }
			if (!made) return {index};
			const recorded = await history.recordVersion(manifest, {file, text, entry, reason: 'save', now: clock()});
			return {kind: 'history-checkpoint', index, writes: await historyWrites({...recorded, writes: [...writes, ...recorded.writes]}, {entry, prior, history}), canonical: [canonicalProof(file, id, proved.ledger)], historyPreparation: history};
		}), {bodies: []});
		return made ? snapshot : null;
	});
	const writeHistory = (path, value, options) => {
		const bytes = exactBytes(value);
		return underLease(lease => lease.writeHistory(path, bytes, options));
	};
	const restoreHistory = (files = []) => underLease(async lease => {
		admissionGuard?.();
		let pastKept = 0, pastFailed = 0, unplaced = 0, pastWhy = '', pastObjectsFailed = 0;
		const created = [];
		const writePast = async (past, bytes) => {
			if (await lease.writeHistory(past, bytes, {immutable: true}))
				created.push({file: 'history/' + past, bytes, actual: await store.read('history/' + past)});
		};
		for (const file of files) {
			if ((/^(?:imports\/[^/\\]+\.json|thumbs\/[^/\\]+)$/.test(file?.name || '') || isFilePath(file?.name || '')) && file.bytes) continue;
			const past = /^history\/((?:texts|blobs|manifests)\/[^/]+)$/.exec(file?.name || '')?.[1];
			if (isNoteFile(file?.sourcePath)) continue;
			if (!past || !file.bytes) { if (file?.name) unplaced++; continue; }
			try {
				if (past.startsWith('manifests/')) {
					const noteId = /^manifests\/(.+)\.json$/.exec(past)?.[1]?.replace('!', ':');
					if (await store.read('history/' + past) != null) { pastKept++; continue; }
					const restored = parseManifest(file.bytes, {noteId, now: clock()});
					const checked = new Set();
					for (const version of restored.versions) if (!checked.has(version.hash)) {
						await materialize(restored, version.id, name => store.read('history/' + name));
						checked.add(version.hash);
					}
				}
				await writePast(past, file.bytes);
			} catch (error) {
				if (past.startsWith('manifests/')) pastFailed++; else pastObjectsFailed++;
				pastWhy = pastWhy || String(error?.message || error);
			}
		}
		return {pastKept, pastFailed, unplaced, pastWhy, pastObjectsFailed, created};
	});
	const historyInventory = async (includeBytes = false, index, only) => {
		index ||= (await owner.read(scope)).index;
		const list = [], unreadable = [], bytes = includeBytes ? new Map() : null;
		const listed = new Set((await store.list('history/manifests')).filter(name => !name.startsWith('.')).map(name => 'manifests/' + name));
		const entries = new Map([...Object.values(index.missingFiles || {}).map(row => row.entry), ...Object.values(index.notes)]
			.filter(entry => entry?.id).map(entry => [manifestName(entry.id), entry]));
		const roots = new Set([...listed, ...entries.keys(), ...Object.keys(index.tombstones || {}).map(manifestName)]);
		const paths = only ? [...roots].filter(only) : [...roots];
		for (let at = 0; at < paths.length; at += 16) {
			const batch = paths.slice(at, at + 16);
			const read = await Promise.allSettled(batch.map(path => store.read('history/' + path)));
			const fault = read.find(row => row.status === 'rejected'); if (fault) throw fault.reason;
			for (let i = 0; i < batch.length; i++) {
				const path = batch[i], held = read[i].value, entry = entries.get(path); bytes?.set(path, held);
				if (held == null && !listed.has(path) && !entry?.canonicalHistory) continue;
				try {
					const noteId = path.slice('manifests/'.length).replace(/\.json$/, '').replace('!', ':');
					if (held == null || manifestName(noteId) !== path) throw fail('history', 'History manifest missing or misnamed.');
					const manifest = parseManifest(held, {noteId, now: clock()});
					if (entry?.canonicalHistory && manifest.canonical?.sha256 !== entry.canonicalHistory) throw fail('history', 'The indexed history changed.');
					list.push(manifest);
				} catch (_) { unreadable.push(path); }
			}
		}
		return {list, unreadable, ...(bytes ? {bytes} : {})};
	};
	const historyRoots = list => canonicalJSON(list.toSorted((a, b) => a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0));
	const unreferencedHistory = async (index, area = 'blobs') => {
		const hashes = (await store.list('history/' + area)).filter(name => /^[0-9a-f]{64}$/.test(name));
		if (!hashes.length) return [];
		const roots = await historyInventory(true, index);
		if (roots.unreadable.length) throw fail('history', 'Retained history could not be checked. No private copy was removed.');
		const {state: sync} = await readSyncStateBytes(store);
		const {base = {}} = sync.plain?.replica ? await readReplicaCheckpoint(sync.plain.replica) : {}, arrived = new Set();
		for (const [file, entry] of Object.entries(index.notes)) if (entry.pulledFrom && (base[file] || base[entry.pulledFrom.file])) arrived.add(entry.pulledFrom.file + '\n' + entry.pulledFrom.hash);
		const settled = text => !arrived.size ? text : JSON.stringify(JSON.parse(text), (key, value) => key === 'pulledFrom' && arrived.has(value?.file + '\n' + value?.hash) ? undefined : value);
		delete sync.lockedFiles; delete sync.lockedNotes; delete sync.lockedWaits;
		const kept = new Set(), scan = createHistoryReferenceClient();
		try {
			await scan.candidates(hashes);
			const retain = async bytes => { for (const hash of await scan.scan(bytes)) kept.add(hash); };
			await retain(encodeSyncState(sync));
			await retain(exactBytes(settled(serializeIndex(index))));
			for (const bytes of roots.bytes.values()) if (bytes != null) await retain(exactBytes(settled(typeof bytes === 'string' ? bytes : decodeIndex(bytes))));
			for (const name of await store.list('imports')) {
				const bytes = await store.read('imports/' + name);
				if (bytes == null) throw fail('history', 'Retained import custody changed.');
				try { JSON.parse(decodeIndex(bytes)); } catch { throw fail('history', 'Retained import custody is unreadable.'); }
				await retain(exactBytes(bytes));
			}
		} finally { scan.close(); }
		return hashes.filter(hash => !kept.has(hash));
	};
	const tidyHistory = (expected, {now, until = now}) => {
		const reviewed = historyRoots(expected);
		return underLease(async lease => {
			let plan;
			const snapshot = await lease.transact(async ({index}) => {
				const fresh = await historyInventory(true, index);
				if (fresh.unreadable.length || historyRoots(fresh.list) !== reviewed) throw fail('history_changed', 'History changed while Tidy was open.');
				plan = await thin(fresh.list, {now, until, complete: true, names: mediaNames});
				const writes = [], canonical = [], next = copy(index);
				for (const row of plan.writes) {
					const held = row.immutable ? await store.read('history/' + row.name) : fresh.bytes.get(row.name);
					if (row.immutable && held != null) continue;
					writes.push({file: 'history/' + row.name, bytes: row.bytes, expectedDigest: await digest(held)});
				}
				for (const [file, entry] of [...Object.entries(next.notes), ...Object.values(next.missingFiles || {}).map(row => [null, row.entry])]) {
					const ledger = plan.canonical.get(entry?.id);
					if (!ledger || !entry.canonicalHistory) continue;
					entry.canonicalHistory = ledger;
					if (file) canonical.push({file, id: entry.id, history: 'history/' + manifestName(entry.id), ledger});
				}
				if (until) next.historyTidied = Math.max(next.historyTidied || 0, until);
				return {kind: 'history-tidy', index: next, writes, ...(canonical.length ? {canonical} : {})};
			});
			const fresh = await historyInventory(false, (await lease.read()).index);
			if (snapshot.dropped?.length || fresh.unreadable.length || historyRoots(fresh.list) !== historyRoots(plan.manifests))
				throw fail('history_cleanup_refused', 'History changed before Tidy could remove its unused objects.');
			let stuck = 0;
			const {index} = await lease.read(), aside = []; for (const name of await store.list()) if (/^\.rapier-(?:history|owner|delete)\.damaged/.test(name)) aside.push(new TextDecoder().decode(await store.read(name) ?? new Uint8Array()));
			for (const area of ['texts', 'blobs']) for (const hash of await unreferencedHistory(index, area)) if (!aside.some(text => text.includes(hash))) try { await store.remove('history/' + area + '/' + hash); } catch (_) { stuck++; }
			return {...snapshot, stuck};
		});
	};
	const everyFolder = async (index, except) => {
		const out = new Set();
		for (const path of [...await store.list('files'), ...Object.keys(index.notes)]) for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) out.add(path.slice(0, at));
		for (const [file, row] of Object.entries(index.notes)) if (row.files && file !== except) out.add(row.files);
		return out;
	};
	const dropFile = async (lease, path, content, history) => {
		const snapshot = await lease.transact(async ({index}) => ({kind: 'attachment-delete', index: await forgetMedia(index, path, content), removes: [{file: path, expectedDigest: content}], writes: await bindHistoryMedia(history, path, content)}));
		if (snapshot.dropped?.includes(path) || await store.stat(path) !== null) throw fail('changed', 'The file changed, so it was not deleted.');
		return snapshot;
	};
	const sweepMoved = async lease => {
		const before = await lease.read({readonly: true}), rows = before.index.movedFiles;
		if (!rows?.length) return;
		const refs = (await scanReferences(before)).files;
		for (const {path, digest: content, to} of rows) {
			const uses = refs.get(path);
			if (uses?.live.length || uses?.trash.length || await storedFileDigest(store, path) !== content || await storedFileDigest(store, to) !== content) continue;
			await dropFile(lease, path, content, uses?.history || []);
		}
		await lease.transact(({index}) => { delete index.movedFiles; return {kind: 'moved-files', index}; });
	};
	const rename = ({file, id, expectedDigest, wanted, linking, text}, {guard} = {}) => owned(async (lease, before) => {
		if (linking !== undefined && !Array.isArray(linking)) throw fail('plan', 'A rename needs a list of linking notes.');
		if (canonicalAuthor()?.kind !== 'agent') {
			try { await readCanonicalOwned(lease, {file, id}); }
			catch (err) { if (['notes_history_unavailable', 'corrupt'].includes(err?.code) && !(err?.code === 'notes_history_unavailable' && err?.cause) && await admitHistory(lease, {file, id, checkCheckpoint: true})) before = await lease.read(); }
		}
		let destination, dropped = 0, patched = 0, patchedFiles = [], selfText, place = null;
		const plan = async ({index, files, bodies}, relink) => planFolderRename({index, files, bodies}, {file, id, expectedDigest, wanted, linking, relink, ascii: store.ascii, now: clock(), readHistory: path => store.read(path), author: canonicalAuthor()});
		if (wanted !== file && isNoteFile(wanted)) {
			const names = before.files.filter(name => name !== file), free = available(wanted, wanted.replace(/\.md$/i, ''), names);
			if (free === wanted) wanted = await availableHere(wanted, wanted.replace(/\.md$/i, ''), names);
		}
		const folder = before.index.notes[file]?.files, bodyOf = linking === undefined ? before.files : [file, ...linking];
		if (folder && text === undefined && isMarkdownNote(file)) {
			await sweepMoved(lease);
			const fresh = await lease.read(), refs = (await scanReferences(fresh)).files, bodies = new Map(); let to = '', words = '';
			for (const name of bodyOf) bodies.set(name, await store.read(name));
			await plan({index: copy(fresh.index), files: fresh.files.slice(), bodies}, (body, at) => { to = at; words = body; return body; });
			if (to) {
				const shared = new Set([...refs].filter(([, uses]) => [...uses.live, ...uses.trash].some(row => row.file !== file) || uses.history.some(row => row.noteId !== id)).map(([path]) => path));
				place = planFileMove({text: words, note: file, to, folder, folders: await everyFolder(fresh.index, file), shared, ascii: store.ascii});
				place.rows = [];
				if (place.moves.size) await store.assertRemovable?.(file);
				for (const [from, at] of place.moves) {
					const bytes = await store.read(from);
					if (bytes == null) { place.moves.delete(from); continue; }
					const content = await digest(bytes);
					if (await storedFileDigest(store, at) !== content) {
						await guard?.(); admissionGuard?.();
						if (store.streamingAttachments && typeof store.writeBlob === 'function') await store.writeBlob(at, new Blob([bytes]));
						else await placeFiles(lease, [{path: at, bytes}], {guard});
					}
					if (await storedFileDigest(store, at) !== content) throw fail('verify', 'verify');
					place.rows.push({path: from, to: at, digest: content});
				}
			}
		}
		const candidates = new Set(), present = new Set();
		if (text === undefined && isMarkdownNote(file)) {
			const raw = await store.read(file);
			if (raw != null) relinkFiles(decode(raw), file, new Map(), file, path => { candidates.add(path); return false; });
			for (const path of candidates) if (await store.read(path) != null) present.add(path);
		}
		const relink = text !== undefined ? () => text : isMarkdownNote(file) ? (body, at) => relinkFiles(body, file, place?.moves || new Map(), at, path => present.has(path) || Boolean(place?.moves.has(path))) : null;
		const snapshot = await lease.transact(async ({index, files, bodies}) => {
			const result = await plan({index, files, bodies}, relink);
			destination = result.file; dropped = result.dropped; patched = result.patched;
			patchedFiles = result.patchedFiles || []; selfText = result.selfText;
			if (place?.moves.size) {
				result.index.notes[destination] = inheritJSON({...result.index.notes[destination], files: place.folder}, result.index.notes[destination]);
				result.index.movedFiles = place.rows;
			}
			return result;
		}, {bodies: bodyOf, admissionGuard: guard});
		if ((snapshot.dropped || []).includes(destination) || (snapshot.dropped || []).includes(file)) throw fail('changed', 'The rename could not finish because a file changed. Open the cards again; no changed file was replaced.');
		if (text !== undefined) wroteOver(id, expectedDigest, before.index.notes[file].canonicalHistory);
		if (place?.moves.size) await sweepMoved(lease).catch(() => {});
		const droppedSet = new Set(snapshot.dropped || []);
		const late = (snapshot.dropped || []).filter(name => name !== destination && name !== file).length;
		return {...snapshot, file: destination, written: patched - late, dropped: dropped + late, patchedFiles: patchedFiles.filter(row => !droppedSet.has(row.file)), moves: [...(place?.moves || [])], ...(selfText === undefined ? {} : {selfText})};
	});
	const trash = ({files, mode = 'expiry', expected = null} = {}) => underLease(async lease => {
		let before = await lease.read(expected ? {bodies: Array.isArray(files) ? files : []} : {readonly: true});
		const ready = snapshot => {
			if (snapshot.pressurePending) throw deletionRefusal(snapshot.pressurePending.failure || {message: snapshot.pressurePending.error}, {pending: true});
		};
		ready(before);
		if (expected) {
			if (!Array.isArray(files)) throw fail('trash', 'Confirmed deletion must name the chosen files.');
			for (const file of files) {
				const proof = expected.get(file), entry = before.index.notes[file];
				if (!proof || !entry || entry.id !== proof.id || entry.trashed !== proof.trashed || await digest(before.bodies.get(file)) !== proof.digest) throw fail('changed', 'A selected note changed. It was kept; review it before deleting.');
			}
		}
		const mine = new Set();
		for (const [file, entry] of Object.entries(before.index.notes)) if (entry.trashed && entry.files && (!files || files.includes(file))) {
			const body = await store.read(file); if (body) try { for (const path of filePaths(decode(body), file)) mine.add(path); } catch (_) {   }
		}
		const admitted = expected && new Map([...expected].map(([file, proof]) => [file, {id: proof.id, content: proof.digest}]));
		let result;
		try {
			result = await runTrash({store, index: before.index, files, mode, expected: admitted, admissionGuard, deviceId: before.index.folderDeviceId, commitIndex: lease.commitIndex, pressureDelete: store.deletePressure ? lease.pressureDelete : null, now: clock(), clock, keep: owner.keepDeletion, checkpoint: (await readSyncStateBytes(store)).state.head?._key || null});
		} catch (error) { throw deletionRefusal(error); }
		if (!expected && result.index === before.index && !result.deleted.length && !result.revived.length && !result.missing.length && !result.deferred.length) {
			const outIndex = copy(before.index);
			return {...before, index: outIndex, result: {...result, index: outIndex}};
		}
		const own = result.deleted.flatMap(file => { const folder = before.index.notes[file]?.files; return folder ? [folder + '/'] : []; });
		if (own.length) try {
			const after = await lease.read(), refs = (await scanReferences(after)).files;
			for (const path of mine) if (own.some(folder => path.startsWith(folder)) && !refs.has(path)) {
				const content = await storedFileDigest(store, path); if (content) await dropFile(lease, path, content, []);
			}
		} catch (error) { result = {...result, filesKept: error.message}; }
		return {...await lease.read(), result};
	}, {deletePressure: !!store.deletePressure});
	const dropGone = index => {
		const here = new Set([...Object.values(index.notes), ...Object.values(index.missingFiles || {}).map(row => row.entry)].map(entry => entry?.id));
		return dropConflicts(index, id => !here.has(id));
	};
	const sweepBlobs = async (index, wanted = () => true) => {
		const removes = [];
		for (const hash of await unreferencedHistory(index)) {
			if (!wanted(hash)) continue;
			const file = 'history/blobs/' + hash, bytes = await store.read(file);
			if (bytes == null || await sha256(bytes) !== hash) throw fail('history', 'A retained sync original changed. It was kept.');
			removes.push({file, expectedDigest: hash});
		}
		return {kind: 'lock-cleanup', index, removes};
	};
	const finishLockOwned = async (lease, before, {file, id, digest, historyDigest, media = []}) => {
		const present = await store.read(file), entry = before.index.notes[file];
		if (present != null && (entry?.id !== id || await sha256(present) !== digest || await storedFileDigest(store, 'history/' + manifestName(id)) !== historyDigest))
			throw fail('changed', 'This note changed after locking began. Its original and encrypted copy were kept.');
		const sealed = (await readSyncStateBytes(store)).state.lockedHere?.[id]?.[2] || [], parts = sealed.length ? await setAsideParts(store, id, before.index) : [];
		for (const name of sealed) { const part = parts.find(part => part.name === name); if (part?.rest) await store.write(name, part.rest); else if (part || /^\.rapier-stage/.test(name)) await store.remove(name); }
		let tidiedNames = new Set();
		const priors = [], prior = await store.read('history/' + manifestName(id));
		if (prior != null) {
			const {versions, renamedFrom} = parseCanonical(prior, {noteId: id, now: clock()}).manifest;
			tidiedNames = new Set(renamedFrom);
			if (versions.at(-1)?.file === file) for (let i = versions.length - 2; i >= 0 && (versions[i].file === versions[i + 1].file || versions[i + 1].reason === 'rename'); i--) if (versions[i].file !== file) priors.push(versions[i]);
		}
		const checkpoint = async (names, finished = false) => {
			let expected;
			const saved = await lease.transact(async ({index}) => {
				const next = copy(index), paths = [...names];
				for (const row of next.tombstones?.[id] || []) paths.push(row.file);
				if (finished) {
					if (next.tombstones) { delete next.tombstones[id]; if (!Object.keys(next.tombstones).length) delete next.tombstones; }
					if (next.missingFiles?.[file]?.entry?.id === id) delete next.missingFiles[file];
				}
				const {state, bytes} = await readSyncStateBytes(store), sync = copy(state), done = finished && sync.lockedHere?.[id]?.[1];
				if (done) for (const row of Object.values(sync.lockedHere)) if (row[1] === done) row.length = 1;
				if (sync.plain?.base?.[id]) { paths.push(sync.plain.base[id].name); delete sync.plain.base[id]; }
				if ((priors.length || tidiedNames.size) && sync.plain?.replica) { const {base} = await readReplicaCheckpoint(sync.plain.replica); for (const [name, {hash}] of Object.entries(base)) if (hash && tidiedNames.has(await renameMark(name, hash)) && !next.notes[name]) paths.push(name); for (const row of priors) if (base[row.file]?.hash === row.hash && !next.notes[row.file]) paths.push(row.file); }
				const note = markOf(id), known = sync.lockedNotes?.find(row => row.note === note);
				let card = null, replica = null;
				if (sync.plain?.replica) { replica = await readReplicaCheckpoint(sync.plain.replica); const cards = replica.files['.rapier-cards.json'] && await store.read('history/blobs/' + replica.files['.rapier-cards.json']); try { card = JSON.parse(new TextDecoder().decode(cards)).notes?.[file] || null; } catch {} }
				const said = cleanMarks(card?.marks), mine = cleanMarks(entry?.marks);
				if (said.length && entry && (mine.length ? !said.some(mark => mine.includes(mark)) : !entry.pulledFrom && !said.includes(note))) card = null;
				const own = [...mine, ...cleanMarks(card?.marks)], early = !sync.plain?.syncedAt || !replica, was = new Set([...paths, ...priors.map(row => row.file)]);
				const alone = known ? known.alone === true : !early && !tidiedNames.size && Boolean(entry) && !entry.pulledFrom && !entry.marks && own.every(mark => mark === note) && !card?.was && !replica.moves.some(row => was.has(row.from) || was.has(row.to))
					&& ![...was].some(path => replica.base[path] || replica.pending[path] || replica.holds[path] || replica.excluded[path]) && !Object.values(replica.outcomes).some(row => was.has(row.name));
				const marks = cleanMarks([...own, ...(entry && !entry.pulledFrom ? [note] : []), ...(alone ? [] : [markOf(file), ...(card && !cleanMarks(card.marks).length ? cardMarks(file, card) : [])])]);
				const loose = alone ? [] : cleanMarks([markOf(file), ...(typeof card?.was?.file === 'string' ? [markOf(card.was.file)] : [])]), young = Boolean(entry?.pulledFrom) && !card && !own.length;
				const retired = await lockReplicaCheckpoint(sync.plain?.replica, paths);
				if (retired.checkpoint) sync.plain.replica = retired.checkpoint;
				for (const path of retired.names) { if (sync.plain?.media) delete sync.plain.media[path]; if (sync.plain?.cards?.notes) delete sync.plain.cards.notes[path]; }
				const shut = await Promise.all(retired.names.map(path => sha256(path))), files = shut.filter((_, i) => isFilePath(retired.names[i]));
				if (!sync.lockedFiles?.length) sync.lockedSwept = true;
				sync.lockedFiles = [...new Set([...(sync.lockedFiles || []), ...shut])].sort();
				sync.lockedNotes = [...(sync.lockedNotes || []).filter(row => row !== known), {...(known || {note, ...(alone ? {alone} : {}), ...(early ? {early} : {}), ...(young ? {young} : {})}), made: [...new Set([...(known?.made || []), ...[...was].flatMap(path => { const op = replica?.pending[path]; return op?.ifAbsent ? [op.id, op.after].filter(Boolean) : []; })])], names: [...new Set([...(known?.names || []), ...shut.filter(name => !files.includes(name))])].sort(), files: [...new Set([...(known?.files || []), ...files])].sort(), marks: cleanMarks([...(known?.marks || []), ...marks]), loose: cleanMarks([...(known?.loose || []), ...loose])}];
				const write = await syncStateWrite(sync, bytes); expected = await sha256(write.bytes);
				return {kind: 'lock-note', index: next, writes: [write]};
			}, {brief: true});
			if (saved.dropped?.length || await storedFileDigest(store, SYNC_STATE_FILE) !== expected) throw fail('changed', 'The private sync checkpoint could not be retired.');
			return lease.read();
		};
		before = await checkpoint([file]);
		if (present != null) {
			await runTrash({store, index: before.index, files: [file], mode: 'confirmed',
				expected: new Map([[file, {id, content: digest}]]), deviceId, commitIndex: lease.commitIndex,
				now: clock(), clock, keep: null, checkpoint: (await readSyncStateBytes(store)).state.head?._key || null});
		} else {
			await recoverTrash({store, index: before.index, commitIndex: lease.commitIndex, clock, keep: null});
		}
		if (await store.read(file) != null || await store.read('history/' + manifestName(id)) != null)
			throw fail('changed', 'Locking did not finish. The encrypted copy was kept.');
		const after = await lease.read(), references = await scanReferences(after, {}), privatePaths = [file], privateMedia = [];
		for (const {name: path, digest: expected} of media) {
			if (!isFilePath(path)) throw fail('name', 'Invalid locked file');
			if (references.files.has(path)) continue;
			privatePaths.push(path);
			const digest = await storedFileDigest(store, path);
			if (digest == null) continue;
			if (digest !== expected) throw fail('changed', 'A saved file changed while locking. It was kept.');
			privateMedia.push({path, digest});
		}
		await checkpoint(privatePaths, true);
		for (const {path, digest} of privateMedia) {
			if (await storedFileDigest(store, path) !== digest) throw fail('changed', 'A saved file changed while locking. It was kept.');
			await store.remove(path);
			if (await store.read(path) != null) throw fail('verify', 'A private file could not be removed from Notes.');
		}
		await lease.transact(({index}) => { dropGone(index); return sweepBlobs(index); }, {brief: true});
		if (await store.read(OWNER_JOURNAL_FILE) != null) throw fail('pending', 'Private cleanup is still pending.');
		for (const name of await store.list()) if (/^\.rapier-sync-stage-[0-9a-f]{64}\.tmp$/.test(name)) {
			const bytes = await store.read(name);
			if (bytes == null) continue;
			if (await sha256(bytes) !== name.slice('.rapier-sync-stage-'.length, -4)) throw fail('history', 'A retained sync checkpoint changed. It was kept.');
			await store.remove(name);
			if (await store.read(name) != null) throw fail('verify', 'A private sync checkpoint could not be removed.');
		}
		return lease.read();
	};
	const resumeLock = target => owned((lease, before) => finishLockOwned(lease, before, target));
	const sweepOldCopies = async (turn = async () => true) => {
		const waiting = async () => { const {state} = await readSyncStateBytes(store); return state.lockedFiles?.length && !state.lockedSwept; };
		if (!await waiting()) return;
		const alone = job => {
			let gone = false;
			const run = () => underLease(lease => lease.transact(async state => {
				const plan = await job(state);
				if (gone) throw fail('busy', 'Another Rapier syncs these notes. No private copy was removed.');
				return plan;
			}, {brief: true}));
			return locks?.request ? syncAlone(locks, 'rapier-notes-sync:' + scope, run, {lost: () => { gone = true; }}) : run();
		};
		const folders = ['history/texts', 'history/blobs'], kept = new Set(), seen = new Map(), scan = createHistoryReferenceClient();
		const retain = async bytes => { for (const hash of await scan.scan(exactBytes(bytes))) kept.add(hash); };
		const readHistories = async (index, {most = Infinity, tried = new Set(), strict = true} = {}) => {
			const stats = await store.statAll('history/manifests'), ledgers = new Map(Object.values(index.notes).map(entry => [manifestName(entry.id), entry.canonicalHistory])), marks = new Map();
			const roots = await historyInventory(true, index, path => {
				if (tried.has(path) || marks.size >= most) return false;
				const stat = stats.get(path.slice('manifests/'.length)), mark = JSON.stringify([ledgers.get(path), stat?.size, stat?.modified]);
				if ((!stat || stat.modified !== null) && seen.get(path) === mark) return false;
				marks.set(path, mark); return true;
			});
			if (strict && roots.unreadable.length) throw fail('history', 'Retained history could not be checked. No private copy was removed.');
			for (const [path, mark] of marks) {
				tried.add(path); if (roots.unreadable.includes(path)) continue;
				const bytes = roots.bytes.get(path); if (bytes != null) await retain(bytes);
				seen.set(path, mark);
			}
			return marks.size;
		};
		try {
			const left = [...new Set((await Promise.all(folders.map(folder => store.list(folder)))).flat())].filter(name => /^[0-9a-f]{64}$/.test(name));
			await scan.candidates(left);
			const {index} = await owner.read(scope), tried = new Set();
			do { if (!await turn()) return; } while (await readHistories(index, {most: 32, tried, strict: false}));
			await alone(async ({index}) => {
				const {state, bytes} = await readSyncStateBytes(store), replica = await withoutProofs(state.plain?.replica);
				return replica ? {kind: 'lock-cleanup', index, writes: [await syncStateWrite({...state, plain: {...state.plain, replica}}, bytes)]} : {index};
			});
			for (let at = 0, last = false; !last;) {
				if (!await turn()) return;
				let next;
				await alone(async ({index}) => {
					await readHistories(index);
					const {state, bytes: held} = await readSyncStateBytes(store), sync = copy(state); if (sync.plain?.replica) await readReplicaCheckpoint(sync.plain.replica);
					delete sync.lockedFiles; delete sync.lockedNotes; delete sync.lockedWaits;
					await retain(encodeSyncState(sync)); await retain(serializeIndex(index));
					for (const name of await store.list('imports')) {
						const bytes = await store.read('imports/' + name);
						try { JSON.parse(decodeIndex(bytes)); } catch { throw fail('history', 'Retained import custody is unreadable.'); }
						await retain(bytes);
					}
					const removes = [];
					for (next = at; next < left.length && removes.length < 16; next++) if (!kept.has(left[next])) for (const folder of folders) {
						const file = folder + '/' + left[next], bytes = await store.read(file);
						if (bytes != null) removes.push({file, expectedDigest: await sha256(bytes)});
					}
					last = next >= left.length;
					return {kind: 'lock-cleanup', index, removes, writes: last ? [await syncStateWrite({...state, lockedSwept: true}, held)] : []};
				});
				at = next;
			}
		} finally { scan.close(); }
	};
	const sweepLocked = async () => {
		if (!dropGone(copy((await owner.read(scope)).index)).length) return;
		await underLease(lease => lease.transact(({index}) => {
			const named = JSON.stringify(dropGone(index));
			return sweepBlobs(index, hash => named.includes(hash));
		}, {brief: true}));
	};
	const markLock = (lease, change) => lease.transact(async ({index}) => {
		const {state, bytes} = await readSyncStateBytes(store), sync = copy(state);
		return change(sync, index) ? {kind: 'lock-note', index, writes: [await syncStateWrite(sync, bytes)]} : null;
	}, {brief: true});
	const lockedMark = (sync, transfer, ids, whole, pieces) => { const at = whole ? clock() : 0; sync.lockedHere = {...sync.lockedHere, ...Object.fromEntries(ids.map((id, n) => [id, [at, transfer, ...n || !pieces.length ? [] : [pieces]]]))}; };
	const lockedNames = async (sealed, marks) => {
		const here = (await readSyncStateBytes(store)).state.lockedHere || {}, marked = await marks(); let copies = null;
		if (!Object.keys(here).length && !marked.length) return null;
		const {notes} = (await owner.read(scope)).index, taken = new Set(Object.values(notes).map(({id}) => id));
		return {others: Object.keys(notes), drafted: async id => !!id && !taken.has(id) && !Object.hasOwn(here, id) && marked.includes(await sha256(new TextEncoder().encode(id))), when: async id => {
			const row = id && !taken.has(id) && Object.hasOwn(here, id) && here[id];
			return row && (!row[1] || (copies ||= await sealed()).includes(row[1])) ? row[0] : null;
		}};
	};
	const lockNote = ({file, id, digest}, seal) => owned(async (lease, before) => {
		const without = copy(before.index); dropConflicts(without, note => note === id);
		const packet = await prepareLockedNote({store, index: before.index, file, id, digest, blobs: await unreferencedHistory(without)});
		const target = {file, id, digest, historyDigest: await storedFileDigest(store, 'history/' + manifestName(id)),
			media: await Promise.all([...packet.media].map(async name => ({name, digest: await sha256(packet.files.get(name))})))};
		admissionGuard?.();
		const mark = (transfer, {ids = [], whole = false} = {}) => markLock(lease, sync => { lockedMark(sync, transfer, [id, ...ids], whole, packet.pieces); return true; });
		await seal(packet, mark);
		return finishLockOwned(lease, before, target);
	});
	const discardEmpty = ({file, id, expectedDigest}) => owned(async lease => {
		const snapshot = await lease.transact(async ({index, bodies}) => {
			const bytes = bodies.get(file);
			if (!bytes || index.notes[file]?.id !== id || await sha256(bytes) !== expectedDigest || decode(bytes).trim()) throw fail('changed', 'This note is no longer the empty note being discarded. Its words were kept.');
			delete index.notes[file];
			return {kind: 'discard-empty', index, removes: [{file, expectedDigest}]};
		}, {bodies: [file]});
		if (snapshot.files.includes(file)) throw fail('changed', 'This note changed while its empty copy was being discarded. Its words were kept.');
		return snapshot;
	});
	const mark = (files, expected) => owner.transact(scope, async ({index, bodies}) => {
		for (const file of files) { if (!bodies.has(file) || expected && expected.get(file) !== index.notes[file]?.id) throw fail('changed', 'A selected note moved. Open the cards again.'); index = markTrashed(index, file, {digest: await sha256(bodies.get(file)), now: clock()}); }
		return {kind: 'trash', index};
	}, {bodies: files});
	const reviveMedia = (index, file, content) => {
		const same = value => value.normalize('NFC').toLowerCase();
		const past = index.assetTombstones || {};
		const revivals = new Set(index.assetRevivals || []);
		for (const [id, row] of Object.entries(past)) if (row.content === content && (same(row.file) === same(file) || same(row.source) === same(file))) revivals.add(id);
		if (revivals.size) index.assetRevivals = [...revivals].sort();
		return index;
	};
	const filePlace = async (index, note, wanted, {mime = '', folder: given = ''} = {}) => {
		const files = await store.list('files'), entry = index.notes[note];
		const folders = await everyFolder(index, note);
		const folder = entry?.files || given || noteFolder(note, folders, {ascii: store.ascii});
		const name = wanted && (!mime || audioMime(mime, wanted)) ? wanted : recordingName(note.slice(note.lastIndexOf('/') + 1), files.filter(path => path.startsWith(folder + '/')).map(path => path.slice(folder.length + 1)), mime);
		const path = noteFilePath(folder, name, files, {ascii: store.ascii});
		return isFilePath(path) ? {folder, path} : {folder: entry?.files || given, path: noteFilePath('attachments', name, files, {ascii: store.ascii})};
	};
	const recordPlace = (index, note, folder) => {
		const entry = note && index.notes[note];
		if (entry && folder && entry.files !== folder) index.notes[note] = inheritJSON({...entry, files: folder}, entry);
		return index;
	};
	const keepFile = async (lease, note, wanted, bytes, {mime = '', fresh = false, folder: given = '', signal, onProgress, guard} = {}) => {
		await guard?.();
		const blob = bytes instanceof Blob, raw = blob ? null : exactBytes(bytes), size = blob ? bytes.size : raw.byteLength;
		const decision = mime ? {refusal: ''} : attachmentIntake([{name: wanted || 'Recording', size}], {streaming: store.streamingAttachments === true});
		if (decision.refusal) throw fail('size', decision.refusal);
		const index = (await lease.read({readonly: true})).index;
		if (!index.notes[note] && !fresh) throw fail('missing', NOT_ADDED);
		const {folder, path} = await filePlace(index, note, wanted, {mime, folder: given});
		const name = path.slice(path.lastIndexOf('/') + 1);
		if (blob) {
			if (!store.streamingAttachments || typeof store.writeBlob !== 'function') throw fail('storage', 'This store cannot keep a streamed file. Keep the original and open Notes with persistent storage.');
			checkByteAbort(signal); await guard?.(); admissionGuard?.();
			const proof = await store.writeBlob(path, bytes, {signal, onProgress});
			try {
				const snapshot = await lease.transact(({index}) => ({kind: 'attachment', index: recordPlace(reviveMedia(index, path, proof.digest), note, folder)}));
				return {...snapshot, path, name, folder, proof};
			} catch (error) { throw Object.assign(new Error(name + ' was completely copied and remains in Saved files, but the library could not be refreshed. No link was added.', {cause: error}), {keptPath: path}); }
		}
		const content = await digest(raw);
		const snapshot = await lease.transact(({index}) => ({kind: 'attachment', index: recordPlace(reviveMedia(index, path, content), note, folder), writes: [{file: path, bytes: raw, createOnly: true}]}), {admissionGuard: guard});
		const landed = snapshot.kept?.find(row => row.file === path)?.name || path;
		if (snapshot.dropped?.includes(path) && landed === path || await digest(await store.read(landed)) !== content)
			throw fail('verify', 'The file copy could not be verified. Keep the original; check Saved files before trying again.');
		return {...snapshot, path: landed, name: landed.slice(landed.lastIndexOf('/') + 1), folder};
	};
	const addFile = (note, wanted, bytes, options) => owned(lease => keepFile(lease, note, wanted, bytes, options));
	const PLACE_BLOB_BYTES = 4 * 1024 * 1024;
	const placeFiles = async (lease, rows, {guard} = {}) => {
		if (!rows.length) return lease.read();
		await guard?.();
		const taken = new Set((await store.list('files')).map(noteNameKey)), prepared = [];
		for (const {path, bytes} of rows) {
			if (!isStoredFile(path) || store.ascii && /[^\x00-\x7f]/.test(path)) throw fail('name', NOT_ADDED);
			if (taken.has(noteNameKey(path))) throw fail('collision', NOT_ADDED);
			taken.add(noteNameKey(path));
			if (store.streamingAttachments === true && typeof store.writeBlob === 'function' && (bytes instanceof Blob || bytes.byteLength > PLACE_BLOB_BYTES)) {
				admissionGuard?.();
				const proof = await store.writeBlob(path, bytes instanceof Blob ? bytes : new Blob([bytes]));
				prepared.push({path, content: proof.digest}); continue;
			}
			const raw = bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : exactBytes(bytes); prepared.push({path, bytes: raw, content: await digest(raw)});
		}
		const snapshot = await lease.transact(({index}) => {
			let next = index;
			for (const row of prepared) next = reviveMedia(next, row.path, row.content);
			return {kind: 'pulled-media', index: next, writes: prepared.filter(row => row.bytes).map(row => ({file: row.path, bytes: row.bytes, createOnly: true}))};
		}, {admissionGuard: guard});
		if (snapshot.dropped?.length) throw fail('collision', NOT_ADDED);
		for (const row of prepared) if (row.bytes && !sameBytes(await store.read(row.path), row.bytes)) throw fail('verify', NOT_ADDED);
		return snapshot;
	};
	const createFiles = (rows, options) => owned(lease => placeFiles(lease, rows, options));
	const emptyReferences = () => ({live: [], trash: [], history: []});
	const scanReferences = async (before, {signal} = {}) => {
		const refs = {files: new Map(), lengths: new Map()}, there = new Set(await store.list('files')), has = path => there.has(path);
		const add = (path, kind, row) => { if (!refs.files.has(path)) refs.files.set(path, emptyReferences()); refs.files.get(path)[kind].push(row); };
		const namesIn = (text, note) => {
			const files = new Map(), rows = filesOf(text, note, {has});
			for (const row of rows) files.set(row.path, (files.get(row.path) || 0) + 1);
			return {files, lengths: rows.map(row => [row.path, linkSeconds(row.text)]).filter(row => row[1] != null)};
		};
		const measure = names => { for (const [path, seconds] of names.lengths) if (!refs.lengths.has(path)) refs.lengths.set(path, seconds); };
		for (const file of before.files.slice().sort()) {
			if (isCodeFile(file)) continue;
			checkByteAbort(signal); const bytes = await store.read(file);
			if (bytes === null) throw fail('changed', file + ' disappeared while file references were checked. No file was deleted.');
			let text;
			try { text = decode(bytes); } catch (_) { throw fail('unreadable', file + ' could not be read. File references are incomplete; no file was deleted.'); }
			const kind = before.index.notes[file]?.trashed === true ? 'trash' : 'live', names = namesIn(text, file);
			for (const [path, n] of names.files) add(path, kind, {file, count: n});
			measure(names);
		}
		const checked = new Map(), owners = new Map();
		for (const name of Object.keys(before.index.notes)) if (!owners.has(before.index.notes[name].id)) owners.set(before.index.notes[name].id, name);
		for (const leaf of (await store.list('history/manifests')).filter(name => !isStagingFile(name)).sort()) {
			checkByteAbort(signal);
			const id = leaf.replace(/\.json$/, '').replace('!', ':'); let manifest;
			try {
				if (manifestName(id) !== 'manifests/' + leaf) throw new Error('unrecognized manifest name');
				const raw = await store.read('history/manifests/' + leaf); if (raw === null) throw new Error('missing manifest');
				manifest = parseManifest(raw, {noteId: id, now: clock()});
			} catch (error) { throw fail('unreadable', 'Retained history ' + leaf + ' could not be checked. No file was deleted.'); }
			const owner = owners.get(id) ?? manifest.file;
			for (const historical of owner && isCodeFile(owner) ? [] : canonicalSources(manifest)) {
				const names = namesIn(historical.text, owner || manifest.file);
				for (const [path, n] of names.files) add(path, 'history', {file: manifest.file, noteId: id, act: historical.act, time: historical.time, count: n});
				measure(names);
			}
			for (const version of manifest.versions) {
				if (isCodeFile(version.file)) continue;
				checkByteAbort(signal);
				const key = version.file + '\0' + version.hash + JSON.stringify(manifest.objects[version.hash]);
				let names = checked.get(key);
				if (!names) {
					try { const past = await materialize(manifest, version.id, path => store.read('history/' + path)); names = namesIn(past.text, version.file); }
					catch (error) { throw fail('unreadable', 'Retained version ' + version.id + ' of ' + version.file + ' could not be verified. No file was deleted.'); }
					checked.set(key, names);
				}
				for (const [path, n] of names.files) add(path, 'history', {file: version.file, noteId: id, version: version.id, time: version.time, count: n});
				measure(names);
			}
		}
		return refs;
	};
	const fileReferences = options => owned((lease, before) => scanReferences(before, options));
	const deletionReview = async (path, before, options = {}) => {
		if (!isFilePath(path)) throw fail('name', 'path');
		const stat = await store.stat(path);
		if (!stat) throw fail('missing', path + ' is no longer in Saved files.');
		const refs = (await scanReferences(before, options)).files.get(path) || emptyReferences();
		const digest = await storedFileDigest(store, path, options);
		if (digest === null || (await store.stat(path))?.size !== stat.size) throw fail('changed', 'The file changed while it was checked. Nothing was deleted.');
		return {path, name: path.slice(path.lastIndexOf('/') + 1), size: stat.size, digest, ...refs};
	};
	const reviewFileDeletion = (path, options) => owned((lease, before) => deletionReview(path, before, options));
	const forgetMedia = async (index, path, content) => {
		const previous = (await readSyncStateBytes(store)).state.head?.assets?.[path], source = previous?.content === content ? previous.source : path;
		const opId = deviceId + ':' + crypto.randomUUID();
		index.assetTombstones = inheritJSON({...index.assetTombstones, [opId]: {opId, file: path, source, content, device: deviceId, at: clock()}}, index.assetTombstones);
		return index;
	};

	const mediaNames = note => text => filePaths(text, note);
	const bindHistoryMedia = async (history, path, content) => {
		const writes = [];
		for (const id of new Set(history.map(row => row.noteId))) {
			const name = 'history/' + manifestName(id), prior = await store.read(name), manifest = parseManifest(prior, {noteId: id, now: clock()});
			const media = manifest.canonical && bindMedia(manifest.canonical, manifest.media, path, content, mediaNames(manifest.file || ''), {close: true});
			if (media && media !== manifest.media) writes.push({file: name, bytes: exactBytes(serializeManifest(inheritJSON({...manifest, media}, manifest))), expectedDigest: await digest(prior)});
		}
		return writes;
	};
	const relocateSyncMedia = ({path, target, expected, content, bytes, notes}, {guard, checkpoint}) => owned(async (lease, before) => {
		if (path === target || !isFilePath(path) || !isFilePath(target)) throw fail('name', 'The media names changed.');
		const original = await store.read(path), held = await store.read(target), incoming = await digest(bytes);
		if (await digest(original) !== expected || held && await digest(held) !== expected || incoming !== content || incoming === expected) throw fail('changed', 'The media changed before its copies were kept.');
		const planned = new Map(notes.map(row => [row.file, row]));
		if (planned.size !== notes.length) throw fail('changed', 'A note was planned twice.');
		const refs = (await scanReferences(before)).files.get(path) || emptyReferences();
		if (refs.live.some(row => !planned.has(row.file)) || refs.trash.some(row => !planned.has(row.file) && before.index.notes[row.file]?.locked)) throw fail('changed', 'Another note still names the original media.');
		const moved = new Map([[path, target]]), rewrite = (text, note) => relinkFiles(text, note, moved, note);
		const extraTrash = [];
		for (const row of refs.trash) if (!planned.has(row.file)) {
			const proved = await readCanonicalOwned(lease, {file: row.file});
			const text = rewrite(proved.text, row.file);
			if (text === proved.text) throw fail('changed', 'Another note still names the original media.');
			extraTrash.push({file: row.file, expectedDigest: proved.digest, text});
		}
		const allNotes = [...notes, ...extraTrash];
		for (const row of notes) await readCanonicalOwned(lease, {file: row.file});
		const result = await lease.transact(async ({index, bodies}) => {
			await guard();
			const writes = new Map([[target, {file: target, bytes: original, expectedDigest: held ? expected : null}],
				[path, {file: path, bytes, expectedDigest: expected, requires: target}]]), canonical = [];
			for (const row of await bindHistoryMedia(refs.history, path, expected)) writes.set(row.file, {...row, requires: target});
			for (const row of allNotes) {
				const body = bodies.get(row.file), current = decode(body);
				if (await digest(body) !== row.expectedDigest || current === row.text || rewrite(current, row.file) !== row.text) throw fail('changed', 'A note changed before its media was kept.');
				const plan = await planCanonicalChange(index, {file: row.file, current, next: row.text, operation: 'notes.sync.media', wholeReferences: true});
				if (index.notes[row.file]?.trashed === true) {
					const nextRev = index.notes[row.file].revision;
					index.notes[row.file] = inheritJSON({...index.notes[row.file], trashRevision: nextRev, trashDigest: nextRev.slice(7)}, index.notes[row.file]);
				}
				const history = plan.writes.find(item => item.file === 'history/' + manifestName(index.notes[row.file].id));
				const proof = parseCanonical(history.bytes, {noteId: index.notes[row.file].id, text: row.text, now: clock()});
				proof.manifest.media = bindMedia(proof.ledger, proof.manifest.media, path, expected, mediaNames(row.file), {close: true});
				proof.manifest.media = bindMedia(proof.ledger, proof.manifest.media, target, expected, mediaNames(row.file));
				history.bytes = exactBytes(serializeManifest(proof.manifest));
				writes.set(row.file, {file: row.file, bytes: exactBytes(row.text), expectedDigest: row.expectedDigest, requires: target});
				for (const item of plan.writes) writes.set(item.file, {...item, requires: target});
				canonical.push(...plan.canonical);
			}
			const sync = await readSyncStateBytes(store);
			const state = await checkpoint(sync.state);
			writes.set(SYNC_STATE_FILE, await syncStateWrite(state, sync.bytes));
			return {kind: 'sync-media-relocate', index, writes: [...writes.values()], ...(canonical.length ? {canonical} : {})};
		}, {bodies: allNotes.map(row => row.file), admissionGuard: guard});
		if (result.dropped?.length || await digest(await store.read(path)) !== incoming || await digest(await store.read(target)) !== expected) throw fail('changed', 'The media relocation could not finish. Its originals were kept.');
		return result;
	});
	const removeSyncedMedia = (path, expectedDigest, {guard} = {}) => owned(async (lease, before) => {
		if (!isFilePath(path)) throw fail('name', 'The media name is not valid.');
		const bytes = await store.read(path);
		if (bytes == null) return true;
		if (await digest(bytes) !== expectedDigest) throw fail('changed', 'The media changed before it could be removed.');
		const refs = (await scanReferences(before)).files.get(path) || emptyReferences();
		if (refs.live.length) return false;
		const snapshot = await lease.transact(async ({index}) => {
			await guard?.();
			return {kind: 'attachment-delete', index: await forgetMedia(index, path, expectedDigest), removes: [{file: path, expectedDigest}], writes: await bindHistoryMedia(refs.history, path, expectedDigest)};
		}, {admissionGuard: guard});
		if (snapshot.dropped?.includes(path) || await store.read(path) !== null) throw fail('changed', 'The media changed before it could be removed.');
		return true;
	});
	const deleteFile = (reviewed, {confirmed = false, unused = false, signal} = {}) => {
		if (confirmed !== true) return Promise.reject(fail('confirmation', 'Deleting a file forever needs its explicit confirmation. Nothing was deleted.'));
		return owned(async (lease, before) => {
			const current = await deletionReview(reviewed?.path, before, {signal});
			if (unused && (current.live.length || current.trash.length)) throw fail('referenced', 'A note still uses this recording. It was kept.');
			if (!eq(current, reviewed)) throw fail('changed', 'This file or the places that name it changed. Review Delete forever again; nothing was deleted.');
			checkByteAbort(signal);
			const {path} = current;
			const snapshot = await dropFile(lease, path, current.digest, current.history);
			return {...snapshot, path, name: current.name};
		});
	};
	const deleteRecording = (reviewed, options) => deleteFile(reviewed, {...options, unused: true});
	const asset = (file, bytes) => tracked(() => owner.transact(scope, async ({index}) => {
		if (!isStoredFile(file) && !/^thumbs\//.test(file) && !isImportReceiptFile(file)) throw fail('name', 'This is not a local media or import receipt file.');
		const before = await store.read(file);
		if (before != null && await digest(before) !== await digest(bytes)) throw fail('collision', 'A file with this name is already here; it was kept.');
		return {kind: 'media', index: before == null && !isImportReceiptFile(file) ? reviveMedia(index, file, await digest(bytes)) : index, writes: before == null ? [{file, bytes, createOnly: true}] : []};
	}));
	const retainedReference = async (path, index, files) => {
		const checked = new Set();
		for (const file of files) {
			if (!isNoteFile(file)) continue;
			const id = index.notes?.[file]?.id;
			if (typeof id !== 'string' || !id) continue;
			let past;
			try { past = manifestName(id); } catch (_) { continue; }
			let manifest;
			try { manifest = parseManifest(await store.read('history/' + past), {noteId: id, now: clock()}); }
			catch (error) { throw fail('unreadable', 'The retained past of ' + file + ' could not be read, so this recording was kept in case one of its old versions plays it.'); }
			for (const historical of isCodeFile(file) ? [] : canonicalSources(manifest)) if (filePaths(historical.text, file).includes(path)) throw fail('referenced', 'Canonical history still uses this recording. It was kept.');
			for (const version of manifest.versions) {
				if (checked.has(version.hash)) continue;
				checked.add(version.hash);
				let body;
				try { body = await materialize(manifest, version.id, object => store.read('history/' + object)); }
				catch (error) { throw fail('unreadable', 'A retained version of ' + file + ' could not be verified, so this recording was kept in case it plays it.'); }
				if (filePaths(body.text, version.file).includes(path)) throw fail('referenced', 'A retained version of ' + file + ' still uses this recording. It was kept.');
			}
		}
	};
	const discardFile = (path, {expectedDigest} = {}) => owned((lease, before) => lease.transact(async ({index, files, bodies}) => {
		if (!isFilePath(path)) throw fail('name', 'path');
		if (files.some(file => !bodies.has(file))) throw fail('changed', 'The folder gained a note while its recordings were being checked. The recording was kept.');
		for (const [note, bytes] of bodies) {
			let text; try { text = decode(bytes); } catch (_) { throw fail('unreadable', 'A note could not be checked for recordings. The recording was kept.'); }
			if (filePaths(text, note).includes(path)) throw fail('referenced', 'A note still uses this recording. It was kept.');
		}
		await retainedReference(path, index, files);
		const file = path, bytes = await store.read(file);
		if (expectedDigest !== undefined && bytes != null && await digest(bytes) !== expectedDigest) throw fail('changed', 'This recording changed; nothing was lost.');
		const proof = bytes == null ? null : expectedDigest ?? await digest(bytes);
		return {kind: 'discard-recording', index: proof ? await forgetMedia(index, file, proof) : index, removes: bytes == null ? [] : [{file, expectedDigest: proof}]};
	}, {bodies: before.files}));
	const receiptPlan = async (index, receipt, checkpoint, readReceipt) => {
		const found = (index.imports || []).filter(row => row?.id === receipt.id), prior = found[0];
		if (found.length > 1) throw fail('import-undo', 'The import receipt is duplicated: ' + receipt.id + '.');
		const encoded = await encodeImportReceipt(receipt, {previous: checkpoint?.receipt, reference: checkpoint?.reference, generation: (index.folderGeneration || 0) + 1});
		const row = encoded.reference;
		if (prior && eq(prior, row)) {
			await readReceipt(receipt.id);
			return {index, writes: [], removes: [], receiptCheckpoint: {receipt: forkReceiptJSON(receipt), reference: copy(row)}};
		}
		if (prior ? !checkpoint || !eq(prior, checkpoint.reference) : checkpoint)
			throw fail('changed', 'Import receipt ' + receipt.id + ' changed or was retired. This landing stopped; its files were kept.');
		let next = appendImportReceipt(index, row);
		const removes = [], retained = new Set(next.imports.map(value => value.id));
		for (const old of index.imports || []) {
			if (retained.has(old.id) && !(old.id === row.id && old.journal && !row.journal)) continue;
			const held = await readReceipt(old.id);
			for (const member of held.members) if (member.file !== row.file) removes.push({file:member.file, expectedDigest:member.digest});
		}
		return {index: next, writes: [{file:row.file,bytes:encoded.bytes,...(prior?.file === row.file ? {expectedDigest:prior.digest,replace:true} : {createOnly:true})}], removes,
			receiptCheckpoint:{receipt:forkReceiptJSON(receipt),reference:copy(row)}};
	};
	const checkpointImportReceipt = (receipt, checkpoint) => underLease(async lease => {
		let planned;
		const snapshot = await lease.transact(async ({index,readImportReceipt}) => {
			planned = await receiptPlan(index,receipt,checkpoint,readImportReceipt);
			return {kind:'import-receipt',index:planned.index,writes:planned.writes,removes:planned.removes};
		}, {shallowNotes: true});
		return {...snapshot,receipt:forkReceiptJSON(receipt),receiptCheckpoint:planned.receiptCheckpoint};
	});
	const importBatch = build => underLease(async lease => {
		const before = await lease.read({readonly: true});
		const buildIndex = inheritJSON({...before.index, notes: inheritJSON({...before.index.notes}, before.index.notes), sections: copy(before.index.sections), collapsed: copy(before.index.collapsed)}, before.index);
		const present = await store.list('files'), leaves = folder => present.filter(path => path.startsWith(folder)).map(path => path.slice(folder.length));
		const audioNames = leaves('audio/'), attachmentNames = leaves('attachments/');
		const result = await build({index: buildIndex, files: before.files.slice(), bodies: before.bodies, audioNames, attachmentNames, ascii: store.ascii});
		if ((result.alreadyImported || result.repeatConflict) && !result.notes?.length && !result.attachments?.length && !result.audio?.length && !result.backupFiles?.length && !result.sections?.length && !result.index) return {...before, result};
		const baseFolded = foldedIndexNames.get(before.index) || (() => { const set = new Set(); for (let i = 0; i < before.files.length; i++) set.add(before.files[i].normalize('NFC').toLowerCase()); foldedIndexNames.set(before.index, set); return set; })();
		const addedFolded = new Set(), writes = new Map();
		for (const note of result.notes) {
			const folded = typeof note.file === 'string' ? note.file.normalize('NFC').toLowerCase() : '';
			if (!isNoteFile(note.file) || baseFolded.has(folded) || addedFolded.has(folded)) throw fail('collision', 'An import name is occupied. The import was not renamed behind its links.');
			addedFolded.add(folded);
		}
		for (const row of result.backupFiles || []) {
			if (!isNoteFile(row.name) && !isStoredFile(row.name) && !/^thumbs\/[^/\\]+$/.test(row.name) && !isImportReceiptFile(row.name)) throw fail('name', 'This backup includes a file this Notes folder cannot safely restore: ' + row.name + '. Nothing from this pick was written.');
		}
		result.createdFiles = [];
		const folders = present.concat((result.backupFiles || []).map(row => row.name).filter(isStoredFile), before.files).filter(path => path.includes('/')).map(path => path.slice(0, path.lastIndexOf('/')));
		for (const row of Object.values(before.index.notes)) if (row.files) folders.push(row.files);
		const rows = placeImported(result, {present, folders, ascii: store.ascii});
		await placeFiles(lease, rows.concat((result.backupFiles || []).filter(row => isStoredFile(row.name)).map(row => ({path: row.name, bytes: row.bytes}))));
		for (const row of rows) result.createdFiles.push({file: row.path, bytes: row.bytes});
		for (const row of result.backupFiles || []) if (!isStoredFile(row.name)) writes.set(row.name, {file: row.name, bytes: row.bytes, createOnly: true});
		let receiptCommit; const canonical = [], historyTargets = new Map(), createdHistory = new Map();
		const snapshot = await lease.transact(async ({index,readImportReceipt}) => {
			const historyPreparation = createHistoryPreparation();
			if (result.index) { const generation = index.folderGeneration; index = copy(result.index); if (result.attachments?.length || result.audio?.length || result.backupFiles?.some(row => isStoredFile(row.name))) index.folderGeneration = generation; }
			for (const section of result.sections || []) index = addSection(index, section);
			for (const note of result.notes) {
				if (note.entry?.category) index = addSection(index, note.entry.category);
				if (!note.exactBackup || !writes.has(note.file)) writes.set(note.file, {file: note.file, bytes: (note.exactBackup || isCodeFile(note.file)) && note.bytes ? note.bytes : exactBytes(note.text), createOnly: true});
			}
			if (result.notes.length) index = createEntries(index, result.notes.map(note => ({name: note.file, extra: note.entry || {}})));
			const prepared = await mapImportBatch(result.notes, async note => {
				const entry = inheritJSON({...index.notes[note.file]}, index.notes[note.file]), id = entry.id, path = 'history/' + manifestName(id);
				delete entry.controlVersions;
				const prior = writes.get(path)?.bytes || await store.read(path), now = clock();
				let text; try { text = decode(writes.get(note.file).bytes); } catch (_) { return null; }
				let manifest, ledger = null, sameRestored = false;
				if (prior != null) {
					manifest = historyPreparation.parseManifest(prior, {noteId: id, now});
					if (manifest.canonical !== null) ledger = historyPreparation.readCanonical(manifest, text).ledger;
					else if (entry.canonicalHistory) throw fail('notes_history_unavailable', 'The imported note is missing its canonical history.');
					if (manifest.file === note.file && manifest.current !== null) {
						const currentText = (await historyPreparation.materialize(manifest, manifest.current, name => store.read('history/' + name))).text;
						sameRestored = currentText === text;
					}
				} else {
					if (entry.canonicalHistory) throw fail('notes_history_unavailable', 'The imported note is missing its canonical history.');
					manifest = historyPreparation.freshCanonical(historyPreparation.parseManifest(null, {noteId: id, now}), {filename: leafFilename(note.file), docKind: isCodeFile(note.file) ? 'code' : 'markdown'});
					const created = await historyPreparation.appendCanonical(manifest, {text, author: canonicalAuthor(), operation: 'notes.import', now});
					manifest = created.manifest; ledger = created.ledger;
				}
				if (ledger) entry.canonicalHistory = ledger.sha256;
				entry.revision = 'sha256:' + await sha256(text);
				if (entry.trashed && !note.exactBackup && prior == null) {
					Object.assign(entry, markTrashed({notes: {[note.file]: entry}}, note.file, {digest: entry.revision.slice(7), now: entry.trashedAt ?? now}).notes[note.file]);
				}
				const history = sameRestored ? [] : await canonicalWrites(manifest, {file: note.file, text, entry, prior, now, reason: 'import', history: historyPreparation});
				return {note, entry, history, proof: ledger ? canonicalProof(note.file, id, ledger) : null};
			});
			for (const preparedNote of prepared) {
				if (!preparedNote) continue;
				const {note, entry, history, proof} = preparedNote;
				index.notes[note.file] = entry;
				for (const row of history) {
					writes.set(row.file, {...row, ...(row.expectedDigest === null ? {} : {replace: true})});
					historyTargets.set(row.file, row);
					if (row.expectedDigest === null) createdHistory.set(row.file, row);
				}
				if (proof) canonical.push(proof);
			}

			for (const section of result.sectionsAdded || []) {
				if (!section || before.index.sections.some(row => row.name === section.name)) continue;
				const at = index.sections.findIndex(row => row.name === section.name);
				if (at >= 0) index.sections[at] = inheritJSON({...index.sections[at], ...copy(section), name: index.sections[at].name, collapsed: section.collapsed === true}, index.sections[at], section);
			}
			for (const row of writes.values()) if (isStoredFile(row.file)) index = reviveMedia(index, row.file, await digest(row.bytes));
			if (result.importReceipt) {
				let receipt = result.importReceipt;
				receipt = await prepareImportWrites(receipt, result.notes.map(note => ({note: {...note, bytes: writes.get(note.file).bytes}, entry: index.notes[note.file]})));
				receipt = await prepareImportHistory(receipt, [...historyTargets.values()]);
				receipt = recordImportSections(receipt, index.sections.filter(section => !before.index.sections.some(old => old.name === section.name)));
				receiptCommit = await receiptPlan(index, receipt, result.receiptCheckpoint, readImportReceipt); index = receiptCommit.index;
			}
			return {kind: 'import', index, writes: [...writes.values(), ...(receiptCommit?.writes || [])], removes: receiptCommit?.removes || [], ...(canonical.length ? {canonical, historyPreparation} : {})};
		}, {shallowNotes: true, preRead: !rows.length && !(result.backupFiles || []).some(row => isStoredFile(row.name)) ? before : null});
		result.createdHistory = await mapImportBatch([...createdHistory.values()], async row => ({file: row.file, bytes: row.bytes, actual: await store.read(row.file)}));
		result.createdSections = snapshot.index.sections.filter(section => !before.index.sections.some(old => old.name === section.name));
		return {...snapshot, result, ...(receiptCommit ? {receiptCheckpoint:receiptCommit.receiptCheckpoint} : {})};
	});
	const restoreSnapshot = async (entries, {replace = false, signal, guard, onProgress} = {}) => {
		owner.assertRestore({replace});
		const admit = async () => { checkByteAbort(signal); await guard?.(); checkByteAbort(signal); };
		await admit();
		const plan = entries?.parts ? await planSnapshotStream(entries, {salvage: true}) : await planSnapshot(entries, {salvage: true}), sidecar = plan.files.find(row => row.name === NOTES_INDEX_FILE);
		const identity = [];
		for (const row of plan.files) identity.push([row.name, row.size ?? row.bytes.length, row.sha256 ?? await sha256(row.bytes ?? await row.read())]);
		identity.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
		const restoreSource = await sha256(exactBytes(JSON.stringify(identity)));
		const sourceRows = new Map(plan.files.map(row => [row.name, row]));
		const scratch = await deleteIdleScratch(plan.index, [...sourceRows.keys()], async name => { const row = sourceRows.get(name); return row ? row.bytes ?? await row.read() : null; });
		plan.files = plan.files.filter(row => !scratch.has(row.name));
		let indexBytes = sidecar.bytes ?? await sidecar.read(), checkpoint = null;
		const renewWriter = prepareRestoreWriter(indexBytes);
		const writes = [];
		for (const row of plan.files) {
			if (row === sidecar) continue;
			if (row.name === SYNC_STATE_FILE) {
				let bytes = row.bytes ?? await row.read();
				const state = decodeSyncState(bytes);
				if (state.vault || state.head) {
					bytes = encodeSyncState({rejoin: true, ...(state.vault ? {vault: {...state.vault, credential: null}} : {})});
				}
				checkpoint = {file: row.name, size: bytes.length, digest: await sha256(bytes), read: () => bytes, createOnly: true};
				continue;
			}
			writes.push({file: row.name, size: row.size ?? row.bytes.length, digest: row.sha256 ?? await sha256(row.bytes), read: row.read ?? (() => row.bytes), createOnly: true});
		}
		if (checkpoint) writes.push(checkpoint);
		if (onProgress) { const read = new Set(); for (const row of writes) { const open = row.read; row.read = () => { onProgress(read.add(row.file).size, writes.length); return open(); }; } }
		return tracked(async () => {
			const lease = await owner.acquire(scope);
			try {
				await admit();
				const writer = await lease.restoreWriter(restoreSource) || crypto.randomUUID().replace(/-/g, '');
				indexBytes = renewWriter(writer);
				plan.index = parseIndex(decodeIndex(indexBytes));
				const snapshot = await lease.transact({kind: 'restore', index: plan.index, exactIndex: indexBytes, writes, restoreSource},
					{exactRestore: true, replace, restoreGuard: admit});
				deviceId = snapshot.index.folderDeviceId || '';
				return {...snapshot, verification: plan.verification};
			} finally { await lease.release(); }
		});
	};
	const finishImportUndo = async (lease, before, record) => {
		if (record.undo.cleanup || !record.createdFiles?.length && !record.createdSections?.length && !record.createdHistory?.length) return before;
		const matches = async row => { const bytes = await store.read(row.file); return bytes != null && bytes.length === row.byteLength && await digest(bytes) === row.digest; };
		if (!record.undo.historyCleanup && record.createdHistory?.some(row => row.file.startsWith('history/manifests/'))) {
			const ids = new Set(record.written.filter(row => record.undo.requested.includes(row.file)).map(row => row.id)), live = new Set(Object.values(before.index.notes).map(row => row.id)), removes = [], kept = [];
			for (const row of record.createdHistory.filter(row => row.file.startsWith('history/manifests/'))) {
				const id = row.file.slice('history/manifests/'.length, -5).replace('!', ':');
				if (!ids.has(id) || live.has(id) || !await matches(row)) kept.push(row.file);
				else removes.push({file: row.file, expectedDigest: row.digest});
			}
			before = await lease.transact(async ({index,readImportReceipt}) => {
				const held = await readImportReceipt(record.id);
				record = inheritJSON({...held.receipt, undo: inheritJSON({...held.receipt.undo, historyCleanup: {requested: removes.map(row => row.file), kept}}, held.receipt.undo)}, held.receipt);
				const stored = await receiptPlan(index, record, held, readImportReceipt);
				return {kind:'import-undo-history',index:stored.index,writes:stored.writes,removes:[...removes,...stored.removes]};
			});
		}
		const refs = record.createdFiles?.length ? await scanReferences(before) : null, removes = [], kept = [], shared = new Set();
		for (const leaf of (await store.list('history/manifests')).filter(name => !isStagingFile(name))) {
			const bytes = await store.read('history/manifests/' + leaf);
			if (bytes == null) throw fail('changed', 'Retained history changed during import undo. Its files were kept.');
			let manifest;
			try { const id = leaf.replace(/\.json$/, '').replace('!', ':'); if (manifestName(id) !== 'manifests/' + leaf) throw new Error('unrecognized manifest name'); manifest = parseManifest(bytes, {noteId: id, now: clock()}); }
			catch (_) { throw fail('unreadable', 'Retained history could not be verified during import undo. Its files were kept.'); }
			for (const [hash, object] of Object.entries(manifest.objects)) { shared.add(hash); for (const blob of object.blobs) shared.add(blob.hash); }
		}
		for (const row of [...(record.createdFiles || []), ...(record.createdHistory || []).filter(row => !row.file.startsWith('history/manifests/'))]) {
			let why = !await matches(row) ? 'is absent or changed since this import' : '';
			if (!why && row.file.startsWith('history/')) { if (shared.has(row.file.split('/').at(-1))) why = 'is retained by note history'; }
			else if (!why) {
				const uses = refs.files.get(row.file);
				why = uses?.history.length ? 'is retained by note history' : uses?.live.length || uses?.trash.length ? 'is used by a remaining note' : '';
			}
			if (why) kept.push({file: row.file, why}); else removes.push({file: row.file, expectedDigest: row.digest});
		}
		return lease.transact(async ({index,readImportReceipt}) => {
			const held = await readImportReceipt(record.id); record = held.receipt;
			const sections = importUndoSections(record, index), removedSections = index.sections.filter(row => !sections.includes(row)).map(row => row.name);
			index.sections = sections;
			record = inheritJSON({...record, undo: inheritJSON({...record.undo, cleanup: {requested: removes.map(row => row.file), kept, sections: removedSections}}, record.undo)}, record);
			for (const row of removes) if (isFilePath(row.file)) index = await forgetMedia(index, row.file, row.expectedDigest);
			const stored = await receiptPlan(index,record,held,readImportReceipt);
			return {kind:'import-undo-files',index:stored.index,writes:stored.writes,removes:[...removes,...stored.removes]};
		});
	};
	const importUndo = (receipt, {files, keep = []}, commit) => {
		const id = receipt?.id, options = {files: files?.slice(), keep: keep.slice()};
		return owned(async (lease, before) => {
			const recorded = held => {
				let row = held.receipt;
				if (held.reference.journal) row = finishImportReceipt(row,{status:'cancelled',why:'Stopped at the last durable import checkpoint; unverified arrivals were kept.'});
				const why = importUndoReadiness(row);
				if (why && why !== 'this import was already undone') throw fail('import-undo',why);
				return row;
			};
			let held = await lease.readImportReceipt(id), record = recorded(held);
			if (record.undo) {
				const snapshot = commit ? await finishImportUndo(lease,before,record) : before;
				const current = (await lease.readImportReceipt(id)).receipt;
				return {...snapshot,receipt:current,plan:planImportUndo(record,before.index,new Map()),result:{removed:[],kept:copy(record.undo.kept),alreadyUndone:true},history:[]};
			}
			const listed = new Set(before.files), names = record.written.map(row=>row.file).filter(file=>listed.has(file));
			if (!commit) {
				const snapshot = await lease.read({bodies:names}); held = await lease.readImportReceipt(id); record = recorded(held);
				return {...snapshot,receipt:copy(record),plan:planImportUndo(record,snapshot.index,snapshot.bodies,options)};
			}
			let plan;
			let snapshot = await lease.transact(async ({index,bodies,readImportReceipt}) => {
				held = await readImportReceipt(id); record = recorded(held);
				plan = planImportUndo(record,index,bodies,options);
				if (plan.refuse) throw fail('import-undo',plan.refuse);
				const proofs = new Map(record.written.map(row=>[row.file,row]));
				index.notes = Object.fromEntries(plan.entries);
				const stored = await receiptPlan(index,recordImportUndo(record,plan,{stamp:clock()}),held,readImportReceipt);
				return {kind:'import-undo',index:stored.index,writes:stored.writes,removes:[...plan.remove.map(file=>({file,expectedDigest:proofs.get(file).digest})),...stored.removes]};
			},{bodies:names});
			const present = new Set(snapshot.files), removed = plan.remove.filter(file=>!present.has(file)), kept = [...plan.kept,
				...plan.remove.filter(file=>present.has(file)).map(file=>({file,why:'changed while undo was being committed; its current words were kept'}))];
			record = (await lease.readImportReceipt(id)).receipt;
			snapshot = await finishImportUndo(lease,snapshot,record);
			return {...snapshot,receipt:(await lease.readImportReceipt(id)).receipt,plan,result:{removed,kept,alreadyUndone:false},history:[]};
		});
	};
	const previewImportUndo = (receipt, options = {}) => importUndo(receipt, options, false);
	const undoImport = (receipt, options = {}) => importUndo(receipt, options, true);
	const receiptMembers = (index, lease) => importReceiptMembers(index, row => lease ? lease.readImportReceipt(row.id) : owner.readImportReceipt(scope, row.id));
	const receiptMembersCurrent = async members => {
		for (const member of members) {
			const bytes = await store.read(member.file);
			if (bytes == null || bytes.length !== member.byteLength || await digest(bytes) !== member.digest) return false;
		}
		return true;
	};
	const assertNoPendingDeletion = async () => { if (await owner.pendingDeletion()) throw fail('delete-pending', 'Deletion recovery is still pending. The remaining bytes are kept; a normal backup cannot be certified yet.'); await owner.validateDeletionScratch(); };
	const captureFiles = async () => {
		await assertNoPendingDeletion();
		const rows = [];
		const names = await backupNames({readBytes: name => store.read(name), list: () => store.list(), fileNames: () => store.list('files'),
			 historyNames: sub => store.list('history/' + sub),
			importReceiptNames: () => store.list('imports'), thumbNames: () => store.list('thumbs')});
		if (names.includes(OWNER_JOURNAL_FILE)) throw fail('pending', 'The notes folder has a pending save. Let it finish before making a backup.');
		for (const path of names) {
			const bytes = await store.read(path);
			if (bytes == null) throw fail('changed', 'The notes changed while the backup was collected. Try Backup again.');
			rows.push({name: path, bytes, modified: clock()});
		}
		return rows;
	};
	const backupSnapshot = async () => {
		if (store.deviceOnly) throw fail('notes_locked', 'Locked notes cannot be backed up.');
		await assertNoPendingDeletion();
		let lease;
		try {
			if (store.writable !== false && (!isShared() || locks?.request && channel?.postMessage)) lease = await owner.acquire(scope);
			const snapshot = lease ? await lease.read() : await owner.read(scope);
			await assertNoPendingDeletion();
			const first = await store.read(NOTES_INDEX_FILE), pending = await store.read(OWNER_JOURNAL_FILE);
			if (pending != null) throw fail('pending', 'A note is still being saved. Try Backup again when it has finished.');
			const receipts = await receiptMembers(snapshot.index, lease);
			let released = false;
			return {index: snapshot.index, generation: snapshot.generation,
				current: async () => { if (released) return false; await assertNoPendingDeletion(); return await digest(first) === await digest(await store.read(NOTES_INDEX_FILE)) && await store.read(OWNER_JOURNAL_FILE) == null && await receiptMembersCurrent(receipts); },
				release: async () => { if (released) return; released = true; await lease?.release(); }};
		} catch (error) { await lease?.release(); throw error; }
	};
	const capture = async () => {
		if (store.deviceOnly) throw fail('notes_locked', 'Locked notes cannot be exported.');
		await assertNoPendingDeletion();
		if (store.writable === false || isShared() && (!locks?.request || !channel?.postMessage)) {
			const first = await store.read(NOTES_INDEX_FILE), pending = await store.read(OWNER_JOURNAL_FILE), snapshot = await read();
			const receipts = await receiptMembers(snapshot.index), entries = await captureFiles();
			await assertNoPendingDeletion();
			if (!await receiptMembersCurrent(receipts)) throw fail('changed', 'An import receipt changed during backup. Nothing was certified.');
			if (await digest(first) !== await digest(await store.read(NOTES_INDEX_FILE)) || await digest(pending) !== await digest(await store.read(OWNER_JOURNAL_FILE))) throw fail('busy', 'The folder changed while the backup was collected. Try Backup again.');
			return entries;
		}
		try { return await owned(async (lease, snapshot) => { const members = await receiptMembers(snapshot.index, lease), entries = await captureFiles(); if (!await receiptMembersCurrent(members)) throw fail('changed', 'An import receipt changed during backup. Nothing was certified.'); return entries; }); }
		catch (error) { if (error.code === 'read-only' && store.writable === false) return capture(); throw error; }
	};
	const readFile = async file => {
		if (store.writable === false || isShared() && (!locks?.request || !channel?.postMessage)) {
			const first = await store.read(NOTES_INDEX_FILE), pending = await store.read(OWNER_JOURNAL_FILE), snapshot = await read();
			const listed = isNoteFile(file) && snapshot.files.includes(file);
			const bytes = isNoteFile(file) && !listed ? null : await store.read(file);
			if (listed && bytes == null) throw fail('changed', 'The note disappeared while it was read. Try opening it again.');
			if (await digest(first) !== await digest(await store.read(NOTES_INDEX_FILE)) || await digest(pending) !== await digest(await store.read(OWNER_JOURNAL_FILE))) throw fail('busy', 'The folder changed while the file was read. Try opening it again.');
			return bytes;
		}
		try { return await owned(async () => store.read(file)); }
		catch (error) { if (error.code === 'read-only' && store.writable === false) return readFile(file); throw error; }
	};
	const readImportReceipt = async id => (await owner.readImportReceipt(scope, id)).receipt;
	const recordingCustody = createRecordings({store, owned, underLease, locks, scope, shared: isShared, clock, filePlace, recordPlace, discardFile, admissionGuard,
		canOwn: () => store.writable !== false && (!isShared() || !!(locks?.request && channel?.postMessage)), readSnapshot: () => owner.read(scope)});
	const sameName = (from, to) => from.normalize('NFC').toLowerCase() === to.normalize('NFC').toLowerCase();
	const moveFiles = moves => owned(async lease => {
		const pairs = [];
		for (const item of moves || []) {
			const [from, to] = Array.isArray(item) ? item : [item.from, item.to];
			if (from && to && from !== to) pairs.push([from, to]);
		}
		const snap = await lease.read();
		if (!pairs.length) return snap;
		const [from, to] = pairs[0], alike = pairs.every(([from, to]) => to.includes('/') && sameName(from, to));
		if (!alike || snap.files.includes(to) || await store.read(to) == null) return movePairs(lease, snap, pairs);
		const stayed = pairs.map(([from]) => from);
		if (!store.spelled) return {...snap, moves: stayed.map(file => [file, file]), movedTexts: [], patchedFiles: [], stayed};
		const at = to.split('/').findIndex((part, at) => part !== from.split('/')[at]), named = (file, add) => file.split('/').map((part, i) => i === at ? part + add : part).join('/');
		let add = ' 2'; for (let n = 3; snap.files.some(file => pairs.some(([, to]) => sameName(file, named(to, add)))); n++) add = ' ' + n;
		const first = await movePairs(lease, snap, pairs.map(([from, to]) => [from, named(to, add)]), true), ends = new Map();
		for (const [from, to] of pairs) if (snap.index.notes[from]?.id && first.index.notes[named(to, add)]?.id === snap.index.notes[from].id) ends.set(from, await store.spelled(to));
		const last = !ends.size ? first : await movePairs(lease, first, pairs.filter(([from]) => ends.has(from)).map(([from, to]) => [named(to, add), ends.get(from)]), true);
		const origin = new Map(pairs.map(([from, to]) => [named(to, add), from])), moved = pairs.map(([from, to]) => [from, ends.has(from) && !last.stayed.includes(named(to, add)) ? ends.get(from) : from]);
		return {...last, moves: moved, movedTexts: last.movedTexts.map(row => ({...row, from: origin.get(row.from)})),
			patchedFiles: [...new Map([...first.patchedFiles, ...last.patchedFiles].map(row => [row.file, row])).values()], stayed: moved.filter(([from, to]) => from === to).map(([from]) => from)};
	});
	const movePairs = async (lease, snap, pairs, respell = false) => {
		for (const [file, entry] of Object.entries(snap.index.notes)) {
			if (entry?.id && !entry.trashed && (!entry.canonicalHistory || pairs.some(([from]) => from === file))) {
				try { await readCanonicalOwned(lease, {file, id: entry.id}); }
				catch (err) { if (err?.code === 'notes_history_unavailable') await admitHistory(lease, {file, id: entry.id}); else throw err; }
			}
		}
		const moveMap = new Map(pairs), patchedFiles = [], movedTexts = [];
		const result = await lease.transact(({index, files, readBodies}) => prepareMutation(async () => {
			const liveFiles = Object.keys(index.notes).filter(f => !index.notes[f]?.trashed);
			const bodies = await readBodies(liveFiles);
			const now = clock();
			const texts = new Map();
			for (const [f, b] of bodies) if (b != null && isMarkdownNote(f) && !index.notes[f]?.trashed) texts.set(f, decode(b));
			const lidx = buildLinkIndex(texts);
			lidx.files = new Set(liveFiles);
			resolveLinkIndex(lidx);
			const patches = renameFiles(lidx, texts, pairs);
			const patchByFile = new Map(patches.map(p => [p.file, p.text]));
			const nextNotes = {...index.notes}, nextSections = [...(index.sections || [])];
			const writes = [], removes = [], canonical = [];
			const folderOf = file => file.slice(0, Math.max(0, file.lastIndexOf('/')));
			let sectionOrder = index.sectionOrder;
			for (const [from, to] of pairs) {
				const was = folderOf(from), now = folderOf(to);
				if (was === now || !respell && !sameName(from, to) || !nextSections.some(s => s.name === was)) continue;
				nextSections.forEach((section, at) => { if (section.name === was) nextSections[at] = inheritJSON({...section, name: now}, section); });
				if (Array.isArray(sectionOrder)) sectionOrder = sectionOrder.map(id => id === was ? now : id);
			}
			for (const [from, to] of pairs) {
				const entry = nextNotes[from];
				if (!entry || !bodies.has(from)) throw fail('notes_changed', 'A moved note is missing.');
				if (!moveMap.has(to) && (nextNotes[to] || files.includes(to))) throw fail('taken', to);
				const curText = decode(bodies.get(from));
				const candidates = new Set(), present = new Set();
				if (isMarkdownNote(from)) relinkFiles(curText, from, new Map(), from, path => { candidates.add(path); return false; });
				for (const path of candidates) if (await store.read(path) != null) present.add(path);
				const finalText = isMarkdownNote(from) ? relinkFiles(patchByFile.get(from) ?? curText, from, new Map(), to, path => present.has(path)) : (patchByFile.get(from) ?? curText);
				const path = 'history/' + manifestName(entry.id), prior = await store.read(path);
				const proved = parseCanonical(prior, {noteId: entry.id, now, text: curText});
				const appended = appendCanonical(proved.manifest, {text: finalText, metadata: {...proved.metadata, filename: leafFilename(to)}, author: canonicalAuthor(), operation: 'notes.rename.links', now});
				const folderCat = to.includes('/') ? to.slice(0, to.lastIndexOf('/')) : '';
				const nextCat = folderCat && !isBuiltinSectionName(folderCat) ? folderCat : '';
				if (nextCat && !nextSections.some(s => s.name.toLowerCase() === nextCat.toLowerCase())) nextSections.push({name: nextCat, collapsed: false});
				const updatedEntry = inheritJSON({...entry, ...(nextCat ? {category: nextSections.find(s => s.name.toLowerCase() === nextCat.toLowerCase())?.name || nextCat} : {}), revision: 'sha256:' + await sha256(exactBytes(finalText)), modified: now, canonicalHistory: appended.ledger.sha256}, entry);
				if (!nextCat) delete updatedEntry.category;
				delete nextNotes[from];
				nextNotes[to] = updatedEntry;
				writes.push({file: to, bytes: exactBytes(finalText), createOnly: !moveMap.has(to)});
				for (const hw of await canonicalWrites(appended.manifest, {file: to, text: finalText, entry: updatedEntry, prior, now, reason: 'rename'})) writes.push(hw);
				canonical.push(canonicalProof(to, entry.id, appended.ledger));
				if (![...moveMap.values()].includes(from)) removes.push({file: from, expectedDigest: await sha256(bodies.get(from)), requires: to});
				movedTexts.push({from, to, text: finalText});
			}
			for (const p of patches) {
				if (moveMap.has(p.file)) continue;
				const entry = nextNotes[p.file];
				if (!entry || !bodies.has(p.file)) continue;
				const curText = decode(bodies.get(p.file));
				const changed = await planCanonicalChange({notes: nextNotes}, {file: p.file, current: curText, next: p.text, operation: 'notes.rename.links', now});
				writes.push({file: p.file, bytes: exactBytes(p.text), expectedDigest: await sha256(bodies.get(p.file))});
				for (const hw of changed.writes) writes.push(hw);
				for (const cp of changed.canonical) canonical.push(cp);
				patchedFiles.push({file: p.file, text: p.text});
			}
			const cleanedSections = nextSections.filter(s => !pairs.some(([from]) => from === s.name || from.startsWith(s.name + '/')) || Object.keys(nextNotes).some(f => f.startsWith(s.name + '/') || nextNotes[f]?.category === s.name));
			return {kind: 'rename', index: inheritJSON({...index, notes: nextNotes, sections: cleanedSections, ...(sectionOrder === undefined ? {} : {sectionOrder})}, index), writes, removes, canonical};
		}));
		const landed = (from, to) => !snap.index.notes[from]?.id || result.index.notes[to]?.id === snap.index.notes[from].id, stayed = pairs.filter(([from, to]) => !landed(from, to)).map(([from]) => from);
		return {...result, moves: pairs.map(([from, to]) => [from, stayed.includes(from) ? from : to]), movedTexts: movedTexts.filter(row => !stayed.includes(row.from)), patchedFiles, stayed};
	};
	return {moveFiles, beginRecording: recordingCustody.begin, recoverRecordings: recordingCustody.recover, openRecording: recordingCustody.open, readRecording: recordingCustody.preview, acknowledgeRecording: recordingCustody.acknowledge,
		admitOpen: owner.admitOpen, admitMutation: () => admissionGuard?.(), captureDeletionRecovery: () => owner.captureDeletion(scope), owner, store, scope, locks, read, readCanonical: readCanonicalNote, planCanonicalChange, checkEditorInverse, rebuildIndex, metadata, controls, controlsUndo, reminderActions, reminderChange, leaveVault, create, createPulledBatch, createShared, receiveOverTrash, save, writeHistory, restoreHistory, putBack, wakeEmptied, recordHistory, historyInventory, tidyHistory, rename, trash, lockNote, resumeLock, lockedNames, setAsideToHistory, sweepLocked, sweepOldCopies, discardEmpty, mark, addFile, createFiles, fileReferences, reviewFileDeletion, deleteFile, relocateSyncMedia, removeSyncedMedia, deleteRecording, asset, discardFile, importBatch, checkpointImportReceipt, readImportReceipt, restoreSnapshot, previewImportUndo, undoImport, backupSnapshot, capture, readFile, settle, get deviceId() { return deviceId; }, get pending() { return pending.size + owner.pending; }, close: () => { recordingCustody.close(); owner.close(); channel?.close?.(); }};
}
