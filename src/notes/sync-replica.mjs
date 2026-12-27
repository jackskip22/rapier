// SPDX-License-Identifier: AGPL-3.0-only
import {isNoteFile, isSigned, isAttachmentName, cleanAgent, cleanRemind, noteNameKey} from './model.mjs';
import {isFilePath, linkedFile, filesOf, expectsFile, travels, inFixedFolder, relinkFiles, renamedForm, noteFolder, noteFilePath, fileHref} from './note-files.mjs';
import {plainIgnoredName, plainName, plainOwnProbe} from './plain-store.mjs';
import {scanLinks, resolveAssetPath} from './links.mjs';
import {addSiblingLinkLine} from './sibling-links.mjs';
import {ensureMarkdownParser} from '../spec/md-parser-runtime.mjs';
import {escapeImageAlt, markdownParser, markdownBodyOffset, eachBlockWindow} from '../spec/md-assets.mjs';
import {MARKER as COMMENT_MARKER} from '../spec/md-comments.mjs';
import {canonicalNote, mergeText, inspectTextConflicts} from '../kit/ledger/text-merge.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {observeMoveSource, finishDirectMove} from './sync-replica-first-upload.mjs';
import {reconcileCreated} from './sync-created-observation.mjs';
import {cardMarks, cleanMarks, markOf, CARDS_AREA, CARDS_ABOUT, cardPart, cardHome, cardPartDocument, cardPartText, splitCards} from './sync-card-parts.mjs';
import {reconcileCaseNames} from './sync-case-rename.mjs';
import {decodePersonalAssetBlob, decodePersonalSettings, encodePersonalSettingsWithAssets, mergePersonal, PERSONAL_SETTINGS_INLINE_CAP} from './personal.mjs';

import {replicaPath as path, readReplicaJournal, readReplicaCheckpoint, replicaMediaCopies, lockReplicaCheckpoint} from './sync-checkpoint.mjs';
export {readReplicaJournal, readReplicaCheckpoint, replicaMediaCopies, lockReplicaCheckpoint};
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const HEX = Array.from({length: 256}, (_, i) => i.toString(16).padStart(2, '0'));
const ROOT = '.rapier-sync-core/', CARDS = '.rapier-cards.json', SETTINGS = '.rapier-settings.json', SETTINGS_AREA = '.rapier-settings';
const fold = s => s.normalize('NFC').toLowerCase();
export const replicaCounters = {caseCompares: 0};
class KeyLogMap extends Map {
	constructor() { super(); this.log = []; }
	set(key, value) { if (!super.has(key)) this.log.push([1, key]); return super.set(key, value); }
	delete(key) { const had = super.delete(key); if (had) this.log.push([-1, key]); return had; }
	clear() { for (const key of super.keys()) this.log.push([-1, key]); super.clear(); }
}
const conflictDay = ms => {
	const n = Number(ms), clamped = Number.isFinite(n) ? Math.min(253402300799999, Math.max(0, Math.trunc(n))) : 0;
	return new Date(clamped).toISOString().slice(0, 10);
};
const fitConflictPath = (prefix, stem, middle, ext) => {
	let chars = Array.from(stem);
	const budget = 255 - te.encode(middle + ext).length;
	while (chars.length && te.encode(chars.join('')).length > budget) chars.pop();
	return prefix + chars.join('') + middle + ext;
};
const fail = (code, name = '') => Object.assign(new Error(code), {code, file: name});
const hash = async bytes => {
	if (bytes instanceof Uint8Array && bytes.byteLength < 65536) {
		const h = sha256State(); h.update(bytes); return h.finish();
	}
	const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	let out = '';
	for (let i = 0; i < d.length; i++) out += HEX[d[i]];
	return out;
};
function same(a, b) {
	if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
	if (a === b) return true;
	if (typeof Buffer === 'function' && a.buffer && b.buffer) {
		return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
	}
	if (a.length >= 16 && a.buffer && b.buffer) {
		const da = new DataView(a.buffer, a.byteOffset, a.byteLength), db = new DataView(b.buffer, b.byteOffset, b.byteLength);
		const limit = a.length - 4;
		let i = 0;
		for (; i <= limit; i += 4) if (da.getUint32(i, true) !== db.getUint32(i, true)) return false;
		for (; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const operationHashes = op => op.merge ? [op.hash, op.merge.from, op.merge.peer] : [op.hash];
const media = isFilePath;
const nestedNote = name => name.includes('/') && isNoteFile(name);
const placed = name => media(name) || nestedNote(name) ? ['files', name] : cardPart(name) ? [CARDS_AREA, name.slice(CARDS_AREA.length + 1)] : settingsAsset(name) ? [SETTINGS_AREA, name.slice(SETTINGS_AREA.length + 1)] : ['', name];
const fullName = (area, name) => !area || area === 'notes' || area === 'files' ? name : area + '/' + name;
const settingsAsset = name => /^\.rapier-settings\/[a-f0-9]{64}$/.test(name);
const subArea = name => media(name) || settingsAsset(name);
const foreignCopy = name => /\([^\r\n]*conflicted copy[^()]*\)|\(conflict \d{4}-\d{2}-\d{2}|(?:^|\.)sync-conflict-|-(?:DESKTOP|LAPTOP|WIN)-[A-Za-z0-9-]+(?=\.[^.]+$)/i.test(name);
const outsideSidecar = (area, name) => !area && (/^\.(?:obsidian|trash|stfolder|stversions|stignore|git|github|rapier)$/i.test(name) || (/^\.rapier-(?:cards|settings|sync)(?=[ .-])/i.test(name) && foreignCopy(name))) || /^\.syncthing\..+\.tmp$/i.test(name);
const codeFile = name => name !== CARDS && !cardPart(name) && name !== SETTINGS && !subArea(name) && !/\.md$/i.test(name);
const revision = value => typeof value === 'string' && /^[\x20-\x7e]{1,256}$/.test(value);
const headRevision = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const COHORT_OPERATIONS = 512, COHORT_BYTES = 8 * 1024 * 1024;
const PASSING = new Set(['offline', 'network', 'timeout', 'rate', 'server', 'busy', 'transfer', 'readback', 'unconfirmed', 'conflict']);
const TRANSFERS = 6, TRANSFER_BYTES = 8 * 1024 * 1024;
const gitRevision = async bytes => {
	const prefix = te.encode('blob ' + bytes.length + '\0'), value = new Uint8Array(prefix.length + bytes.length);
	value.set(prefix); value.set(bytes, prefix.length);
	return [...new Uint8Array(await crypto.subtle.digest('SHA-1', value))].map(v => v.toString(16).padStart(2, '0')).join('');
};
function providerPath(name) {
	try { for (const part of name.split('/')) plainName(part); }
	catch (error) { throw Object.assign(error, {file: name}); }
}
const ignoredPath = name => plainIgnoredName(name.slice(name.lastIndexOf('/') + 1));
function holdNameRefusals(next, names, ignoreJunk = true) {
	let first;
	for (const name of names) {
		if (ignoreJunk && ignoredPath(name)) continue;
		try { providerPath(name); }
		catch (error) { next.holds[name] = error.code || 'name'; first ||= error; }
	}
	if (first) next.last = 'waiting';
	return first;
}
const BUILTIN_COLLAPSED = Object.freeze({skills: true, pinned: false, others: false, archive: true, trash: true});
const REMIND_MAX_DATE = 8_640_000_000_000_000;
const REMIND_KEYS = new Set(['at', 'every', 'repeat', 'snoozeMinutes', 'unit']);
const PRIVATE_CARD_KEYS = new Set(['reminder', 'locked', '__proto__', 'constructor', 'prototype']);
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const KNOWN_CARD_NOTE_KEYS = new Set(['at', 'pinned', 'colour', 'category', 'archived', 'order', 'skill', 'kind', 'files', 'agent', 'remind', 'remindDone', 'remindDoneFor', 'remindSnoozedUntil', 'by', 'writers', 'was', 'marks']);
const folderName = value => typeof value === 'string' && isFilePath(value + '/x');
const sameAgent = (a, b) => (!a && !b) || (!!a && !!b && a.by === b.by && a.at === b.at);
const hasBadCardKeys = v => v && typeof v === 'object' && (Array.isArray(v) ? v.some(hasBadCardKeys) : Object.keys(v).some(k => PRIVATE_CARD_KEYS.has(k) || hasBadCardKeys(v[k])));
const cardNoteName = name => {
	if (name.startsWith('.') || name === 'notes.json' || name === 'rapier-backup.json' || PRIVATE_CARD_KEYS.has(name)) return false;
	try { for (const seg of String(name).split('/')) plainName(seg); return true; } catch { return false; }
};
const sameOpaque = (x, y) => (x === undefined) === (y === undefined) && (x === undefined || JSON.stringify(x) === JSON.stringify(y));
const resolveOpaque = (oldVal, lVal, rVal) => {
	if (sameOpaque(lVal, rVal)) return lVal;
	const lc = !sameOpaque(lVal, oldVal), rc = !sameOpaque(rVal, oldVal);
	if (lc && rc) throw fail('conflict', CARDS);
	return rc ? rVal : lVal;
};
async function settings(bytes, options) {
	try { return await decodePersonalSettings(bytes, options); }
	catch (error) { throw fail(error?.code === 'newer' ? 'newer' : 'unreadable', SETTINGS); }
}
function parsedCards(bytes) { try { return JSON.parse(td.decode(bytes)); } catch { throw fail('unreadable', CARDS); } }
const cards = bytes => checkedCards(parsedCards(bytes));
function partCards(name, bytes) {
	const value = parsedCards(bytes);
	if (Number.isSafeInteger(value?.version) && value.version > 1) throw fail('newer', CARDS);
	return checkedCards(cardPartDocument(name, value));
}
function checkedCards(value) {
	if (!value || Array.isArray(value) || typeof value !== 'object') throw fail('unreadable', CARDS);
	if (Number.isSafeInteger(value.version) && value.version > 1) throw fail('newer', CARDS);
	if (value.version !== 1 || hasBadCardKeys(value) ||
		!value.notes || Array.isArray(value.notes) || typeof value.notes !== 'object' ||
		!value.sections || Array.isArray(value.sections) || typeof value.sections !== 'object' ||
		!Array.isArray(value.sections.list) || !Number.isSafeInteger(value.sections.at) || value.sections.list.some(x => typeof x !== 'string')) throw fail('unreadable', CARDS);
	if (value.sections.collapsed !== undefined && (!value.sections.collapsed || Array.isArray(value.sections.collapsed) ||
		typeof value.sections.collapsed !== 'object' || Object.values(value.sections.collapsed).some(v => typeof v !== 'boolean'))) throw fail('unreadable', CARDS);
	if (value.collapsed !== undefined) {
		if (!value.collapsed || Array.isArray(value.collapsed) || typeof value.collapsed !== 'object' || !Number.isSafeInteger(value.collapsed.at)) throw fail('unreadable', CARDS);
		for (const [k, v] of Object.entries(value.collapsed)) if (k !== 'at' && Object.hasOwn(BUILTIN_COLLAPSED, k) && typeof v !== 'boolean') throw fail('unreadable', CARDS);
	}
	if (value.devices !== undefined) {
		if (!value.devices || Array.isArray(value.devices) || typeof value.devices !== 'object') throw fail('unreadable', CARDS);
		for (const [id, info] of Object.entries(value.devices)) {
			if (!DEVICE_ID_RE.test(id) || id === 'files' || !info || Array.isArray(info) || typeof info !== 'object' ||
				typeof info.label !== 'string' || !info.label.trim() || info.label.length > 64 || !Number.isSafeInteger(info.at) || info.at < 0) throw fail('unreadable', CARDS);
		}
	}
	for (const [name, row] of Object.entries(value.notes)) {
		if (!cardNoteName(name) || !row || Array.isArray(row) || typeof row !== 'object' || !Number.isSafeInteger(row.at)) throw fail('unreadable', CARDS);
		if (isNoteFile(name)) {
			for (const key of ['pinned', 'archived', 'skill']) if (row[key] !== undefined && typeof row[key] !== 'boolean') throw fail('unreadable', CARDS);
			for (const key of ['colour', 'category', 'order']) if (row[key] !== undefined && typeof row[key] !== 'string') throw fail('unreadable', CARDS);
			if (row.files !== undefined && !folderName(row.files)) throw fail('unreadable', CARDS);
			if (row.kind !== undefined && (typeof row.kind !== 'string' || !row.kind || row.kind.length > 32)) throw fail('unreadable', CARDS);
			if (row.agent !== undefined && (!row.agent || Array.isArray(row.agent) || typeof row.agent !== 'object' ||
				Object.keys(row.agent).some(k => k !== 'by' && k !== 'at') || !cleanAgent(row.agent))) throw fail('unreadable', CARDS);
			if (row.remind !== undefined && (!row.remind || Array.isArray(row.remind) || typeof row.remind !== 'object' ||
				Object.keys(row.remind).some(k => !REMIND_KEYS.has(k)) || !cleanRemind(row.remind))) throw fail('unreadable', CARDS);
			if (row.remindDone !== undefined && (!Number.isSafeInteger(row.remindDone) || row.remindDone < 0 || row.remindDone > REMIND_MAX_DATE)) throw fail('unreadable', CARDS);
			if (row.remindDoneFor !== undefined && typeof row.remindDoneFor !== 'string') throw fail('unreadable', CARDS);
			if (row.remindSnoozedUntil !== undefined && (!Number.isSafeInteger(row.remindSnoozedUntil) || row.remindSnoozedUntil < 0 || row.remindSnoozedUntil > REMIND_MAX_DATE)) throw fail('unreadable', CARDS);
			if ((row.remindDone !== undefined || row.remindDoneFor !== undefined || row.remindSnoozedUntil !== undefined) && !row.remind) throw fail('unreadable', CARDS);
			if (row.by !== undefined && (typeof row.by !== 'string' || !DEVICE_ID_RE.test(row.by) || row.by === 'files')) throw fail('unreadable', CARDS);
			if (row.writers !== undefined) {
				if (!row.writers || Array.isArray(row.writers) || typeof row.writers !== 'object') throw fail('unreadable', CARDS);
				for (const [id, stamp] of Object.entries(row.writers)) if (!DEVICE_ID_RE.test(id) || id === 'files' || !Number.isSafeInteger(stamp) || stamp < 0) throw fail('unreadable', CARDS);
			}
		}
	}
	return value;
}
function mergeCards(before, a, b, moves = []) {
	const notes = {};
	before = {...before, notes: {...before.notes}};
	for (const {from, to} of moves) if (!a.notes[from] && a.notes[to] && b.notes[from] && !before.notes[from]) before.notes[from] = b.notes[from];
	for (const name of [...new Set([...Object.keys(a.notes), ...Object.keys(b.notes), ...Object.keys(before.notes || {})])].sort()) {
		const l = a.notes[name], r = b.notes[name], old = before.notes[name];
		if (!isNoteFile(name)) {
			const row = resolveOpaque(old, l, r);
			if (row !== undefined) notes[name] = row;
			continue;
		}
		if (!l && !r) continue;
		if (!l || !r) { if (!old || !equal(l || r, old)) notes[name] = l || r; continue; }
		const out = {at: Math.max(l.at, r.at)};
		for (const field of ['pinned', 'colour', 'category', 'archived', 'order', 'kind', 'files']) {
			const lc = old ? l[field] !== old[field] : Boolean(l[field]), rc = old ? r[field] !== old[field] : Boolean(r[field]);
			const placed = l.order && r.order && l.order !== r.order;
			const val = field === 'order' && !old ? placed ? l.at !== r.at ? (l.at < r.at ? r.order : l.order) : (l.order < r.order ? l.order : r.order) : r[field] || l[field] :
				rc && (!lc || l.at < r.at) ? r[field] : l[field];
			if (val !== undefined && (field !== 'kind' && field !== 'files' || val !== '')) out[field] = val;
		}
		const lSkill = l.skill === true, rSkill = r.skill === true, oSkill = old?.skill === true;
		if ((rSkill !== oSkill && (lSkill === oSkill || l.at < r.at)) ? rSkill : lSkill) out.skill = true;
		const lKind = l.kind || '', rKind = r.kind || '', oKind = old?.kind || '';
		const kindVal = (rKind !== oKind && (lKind === oKind || l.at < r.at)) ? rKind : lKind;
		if (kindVal) out.kind = kindVal;
		const lAgent = cleanAgent(l.agent), rAgent = cleanAgent(r.agent), oAgent = old ? cleanAgent(old.agent) : null;
		const agentVal = (!sameAgent(rAgent, oAgent) && (sameAgent(lAgent, oAgent) || l.at < r.at)) ? rAgent : lAgent;
		if (agentVal) out.agent = agentVal;
		const oRem = cleanRemind(old?.remind), lRem = cleanRemind(l.remind), rRem = cleanRemind(r.remind);
		const oBind = oRem ? JSON.stringify(oRem) : '', lBind = lRem ? JSON.stringify(lRem) : '', rBind = rRem ? JSON.stringify(rRem) : '';
		const rem = (rBind !== oBind && (lBind === oBind || l.at < r.at)) ? rRem : lRem;
		if (rem) {
			out.remind = rem;
			const bind = JSON.stringify(rem);
			const stateOf = x => {
				const xb = cleanRemind(x?.remind);
				if (!xb || JSON.stringify(xb) !== bind || x.remindDoneFor !== bind) return {done: 0, snooze: 0};
				const done = Number.isSafeInteger(x.remindDone) && x.remindDone > 0 ? x.remindDone : 0;
				const snooze = Number.isSafeInteger(x.remindSnoozedUntil) && x.remindSnoozedUntil > done ? x.remindSnoozedUntil : 0;
				return {done, snooze};
			};
			const oS = stateOf(old), lS = stateOf(l), rS = stateOf(r);
			const done = lS.done > 0 && rS.done > 0 ? Math.max(lS.done, rS.done) : (rS.done !== oS.done && (lS.done === oS.done || l.at < r.at)) ? rS.done : lS.done;
			const lDismissed = lS.done === done && done > 0 && lS.snooze === 0 && (lS.done !== oS.done || oS.snooze > oS.done);
			const rDismissed = rS.done === done && done > 0 && rS.snooze === 0 && (rS.done !== oS.done || oS.snooze > oS.done);
			let snooze = 0;
			if (!lDismissed && !rDismissed) {
				const lSnz = lS.snooze > done ? lS.snooze : 0, rSnz = rS.snooze > done ? rS.snooze : 0, oSnz = oS.snooze > done ? oS.snooze : 0;
				snooze = (rSnz !== oSnz && (lSnz === oSnz || l.at < r.at)) ? rSnz : lSnz;
			}
			if (done > 0) out.remindDone = done;
			if (done > 0 || snooze > 0) out.remindDoneFor = bind;
			if (snooze > 0) out.remindSnoozedUntil = snooze;
		}
		if (l.writers || r.writers) {
			const mergedWriters = {};
			for (const id of [...new Set([...Object.keys(l.writers || {}), ...Object.keys(r.writers || {})])].sort()) {
				const stamp = Math.max(l.writers?.[id] || 0, r.writers?.[id] || 0);
				if (stamp > 0) mergedWriters[id] = stamp;
			}
			if (Object.keys(mergedWriters).length) out.writers = mergedWriters;
		}
		const lBy = l.by || '', rBy = r.by || '', oBy = old?.by || '';
		const lByAt = (lBy && out.writers?.[lBy]) || l.at, rByAt = (rBy && out.writers?.[rBy]) || r.at;
		const chosenBy = (rBy !== oBy && (lBy === oBy || lByAt < rByAt)) ? rBy : lBy;
		if (chosenBy) out.by = chosenBy;
		const was = !r.was || l.was?.at >= r.was.at ? l.was : r.was;
		if (was) out.was = was;
		const lMarks = cleanMarks(l.marks), rMarks = cleanMarks(r.marks), oMarks = cleanMarks(old?.marks);
		const marks = !lMarks.length || !rMarks.length ? cleanMarks([...lMarks, ...rMarks, ...(!old && lMarks.length + rMarks.length ? cardMarks(name, lMarks.length ? r : l) : [])]) : cleanMarks([...lMarks, ...rMarks]).filter(mark => !oMarks.includes(mark) || lMarks.includes(mark) && rMarks.includes(mark));
		if (marks.length) out.marks = marks;
		for (const field of [...new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(old || {})])].filter(k => !KNOWN_CARD_NOTE_KEYS.has(k)).sort()) {
			const val = resolveOpaque(old?.[field], l[field], r[field]);
			if (val !== undefined) out[field] = val;
		}
		notes[name] = out;
	}
	const lc = !equal(a.sections.list, before.sections?.list), rc = !equal(b.sections.list, before.sections?.list);
	const chosen = rc && (!lc || a.sections.at < b.sections.at) ? b.sections : a.sections;
	const secList = !before.sections ? [...new Set([...b.sections.list, ...a.sections.list])] : chosen.list;
	const secCollapsed = {};
	let colChanged = false;
	for (const name of secList) {
		const lCol = a.sections.collapsed?.[name] === true, rCol = b.sections.collapsed?.[name] === true, oCol = before.sections?.collapsed?.[name] === true;
		if (lCol !== oCol || rCol !== oCol) colChanged = true;
		if ((rCol !== oCol && (lCol === oCol || a.sections.at < b.sections.at)) ? rCol : lCol) secCollapsed[name] = true;
	}
	const sections = {
		at: !lc && !rc && !colChanged ? Math.max(a.sections.at, b.sections.at) : colChanged ? Math.max(a.sections.at, b.sections.at) : chosen.at,
		list: secList,
		...(Object.keys(secCollapsed).length ? {collapsed: secCollapsed} : {}),
	};
	for (const key of [...new Set([...Object.keys(a.sections), ...Object.keys(b.sections), ...Object.keys(before.sections || {})])].filter(k => k !== 'at' && k !== 'list' && k !== 'collapsed').sort()) {
		const val = resolveOpaque(before.sections?.[key], a.sections[key], b.sections[key]);
		if (val !== undefined) sections[key] = val;
	}
	let collapsed;
	if (a.collapsed || b.collapsed || before.collapsed) {
		const lAt = a.collapsed?.at ?? 0, rAt = b.collapsed?.at ?? 0;
		const mergedCol = {at: Math.max(lAt, rAt)};
		for (const [k, def] of Object.entries(BUILTIN_COLLAPSED)) {
			const lCol = a.collapsed?.[k] ?? def, rCol = b.collapsed?.[k] ?? def, oCol = before.collapsed?.[k] ?? def;
			const val = (rCol !== oCol && (lCol === oCol || lAt < rAt)) ? rCol : lCol;
			if (val !== def) mergedCol[k] = val;
		}
		for (const key of [...new Set([...Object.keys(a.collapsed || {}), ...Object.keys(b.collapsed || {}), ...Object.keys(before.collapsed || {})])].filter(k => k !== 'at' && !Object.hasOwn(BUILTIN_COLLAPSED, k)).sort()) {
			const val = resolveOpaque(before.collapsed?.[key], a.collapsed?.[key], b.collapsed?.[key]);
			if (val !== undefined) mergedCol[key] = val;
		}
		collapsed = mergedCol;
	}
	let devices;
	if (a.devices || b.devices || before.devices) {
		const mergedDevices = {};
		for (const id of [...new Set([...Object.keys(a.devices || {}), ...Object.keys(b.devices || {})])].sort()) {
			const ld = a.devices?.[id], rd = b.devices?.[id];
			mergedDevices[id] = ld && rd ? (ld.at < rd.at ? rd : ld) : (rd || ld);
		}
		if (Object.keys(mergedDevices).length) devices = mergedDevices;
	}
	const rootExtra = {};
	for (const key of [...new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(before)])].filter(k => !['version', 'notes', 'sections', 'collapsed', 'devices'].includes(k)).sort()) {
		const val = resolveOpaque(before[key], a[key], b[key]);
		if (val !== undefined) rootExtra[key] = val;
	}
	return {version: 1, notes, sections, ...(collapsed ? {collapsed} : {}), ...(devices ? {devices} : {}), ...rootExtra};
}

export async function replica({disk, store = null, now = Date.now, guard: admission = () => {}, beforeSettled = () => {}, allows = () => true, canRestore = () => false, canRepublish = () => false, takeBack = () => false, earlier = () => [], device: label = null, settingsInlineCap = PERSONAL_SETTINGS_INLINE_CAP}) {
	if (!disk || !['get', 'put', 'delete', 'keys'].every(key => typeof disk[key] === 'function')) throw fail('disk');
	const stateDeltas = {base: 0, rows: []}, stateSeq = new WeakMap();
	const resetStateDeltas = s => { stateDeltas.base += stateDeltas.rows.length; stateDeltas.rows = []; if (s) stateSeq.set(s, stateDeltas.base); };
	let state, stateJson = null, head = null, serial = 0, queue = Promise.resolve(), running = null, acknowledging = null, fault = null, reload = false, activeCensus = null;
	let filesJsonCache = {map: null, text: '', spans: null}, baseJsonCache = {map: null, text: ''};
	let cachedStatusState = null, cachedFilesDiff = false;
	const FILES_TOKEN = '"\\u0000__RAPIER_FILES__\\u0000"', BASE_TOKEN = '"\\u0000__RAPIER_BASE__\\u0000"';
	function buildFilesJson(map) {
		const keys = Object.keys(map);
		if (!keys.length) return {map, text: '{}', spans: new Map()};
		const parts = ['{'], spans = new Map();
		let pos = 1;
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i], v = map[k];
			const prefix = (i ? ',' : '') + JSON.stringify(k) + ':';
			parts.push(prefix);
			pos += prefix.length;
			if (typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v)) {
				spans.set(k, pos + 1);
				const vJson = '"' + v + '"';
				parts.push(vJson);
				pos += 66;
			} else {
				const vJson = JSON.stringify(v);
				parts.push(vJson);
				pos += vJson.length;
			}
		}
		parts.push('}');
		return {map, text: parts.join(''), spans};
	}
	function assembleJournalJson(s, filesText, baseText) {
		const shell = JSON.stringify({...s, files: '\u0000__RAPIER_FILES__\u0000', base: '\u0000__RAPIER_BASE__\u0000'});
		const fAt = shell.indexOf(FILES_TOKEN), bAt = shell.indexOf(BASE_TOKEN);
		if (fAt < 0 || bAt < 0) return JSON.stringify(s);
		if (fAt < bAt) {
			return shell.slice(0, fAt) + filesText + shell.slice(fAt + FILES_TOKEN.length, bAt) + baseText + shell.slice(bAt + BASE_TOKEN.length);
		}
		return shell.slice(0, bAt) + baseText + shell.slice(bAt + BASE_TOKEN.length, fAt) + filesText + shell.slice(fAt + FILES_TOKEN.length);
	}
	function cloneState(s, cow = false) {
		const out = {
			...s,
			files: cow ? s.files : {...s.files},
			base: cow ? s.base : {...s.base},
			moves: s.moves.map(m => m.native ? {...m, native: {...m.native}} : {...m}),
			pending: {...s.pending},
			outcomes: Object.fromEntries(Object.entries(s.outcomes).map(([k, v]) => [k, {...v}])),
			copies: {...s.copies},
			merges: {...s.merges},
			excluded: {...s.excluded},
			holds: {...s.holds},
		};
		if (s.head && typeof s.head === 'object') out.head = {...s.head};
		if (s.batch && typeof s.batch === 'object') out.batch = structuredClone(s.batch);
		if (s.publication && typeof s.publication === 'object') out.publication = structuredClone(s.publication);
		if (s.refusal && typeof s.refusal === 'object') out.refusal = structuredClone(s.refusal);
		if (s.twins && typeof s.twins === 'object') out.twins = {...s.twins};
		return out;
	}
	const inspected = new Map();
	const twins = new Set();
	const atomic = () => typeof store?.commitBatch === 'function' || typeof store?.batchReceipts === 'function';
	const courier = () => typeof store?.enqueueBatch === 'function' && typeof store.receipts === 'function' && !atomic();
	const fresh = () => ({version: 1, seq: 0, place: null, device: 'device-' + crypto.randomUUID(), files: {}, base: {}, moves: [], pending: {}, outcomes: {}, copies: {}, merges: {}, excluded: {}, holds: {}, last: 'saved', syncedAt: 0});
	const blobSizes = new Map();
	let waveBlobCache = null;
	const rememberSize = (id, length) => { if (blobSizes.size > 8192) blobSizes.clear(); blobSizes.set(id, length); };
	const readBlob = async id => {
		if (waveBlobCache?.has(id)) return waveBlobCache.get(id).slice();
		const bytes = await disk.get(ROOT + 'bytes/' + id);
		if (!(bytes instanceof Uint8Array) || await hash(bytes) !== id) throw fail('storage');
		rememberSize(id, bytes.length);
		const copy = bytes.slice();
		if (waveBlobCache && copy.byteLength <= 256 * 1024) waveBlobCache.set(id, copy);
		return copy;
	};
	const blobLength = async id => blobSizes.has(id) ? blobSizes.get(id) : (await readBlob(id)).length;
	async function blob(bytes, name = '') {
		if (!(bytes instanceof Uint8Array)) throw fail('bytes');
		bytes = bytes.slice();
		const id = await hash(bytes), key = ROOT + 'bytes/' + id, old = await disk.get(key);
		if (!same(old, bytes)) {
			if (old != null && (!(old instanceof Uint8Array) || await hash(old) !== id)) {
				const keeps = row => operationHashes(row).includes(id) || row.dependencies?.some(dep => dep.sha256 === id);
				if (Object.values(state.files).includes(id) || ['base', 'merges'].some(map => Object.values(state[map]).some(row => row.hash === id)) ||
					Object.values(state.pending).some(keeps) || Object.values(state.outcomes).some(row => keeps(row.operation)) ||
					state.batch?.operations.some(row => keeps(row.operation)) || Object.keys(state.copies).some(key => key.endsWith(':' + id))) throw fail('storage', name);
			}
			await disk.put(key, bytes); if (!same(await disk.get(key), bytes)) throw fail('storage', name);
		}
		rememberSize(id, bytes.length);
		return id;
	}
	async function open() {
		const inventory = new Set(await disk.keys()), keys = [...inventory].filter(key => typeof key === 'string' && key.startsWith(ROOT + 'journal/')).sort().reverse();
		let found = null;
		serial = 0; head = null; inspected.clear();
		for (const key of keys) {
			const match = /\/([0-9]{16})-([0-9a-f]{64})$/.exec(key);
			if (!match) throw fail('journal');
			serial = Math.max(serial, Number(match[1]));
			const bytes = await disk.get(key);
			if (!(bytes instanceof Uint8Array) || await hash(bytes) !== match[2]) continue;
			try { found = readReplicaJournal(bytes); } catch { throw fail('journal'); }
			if (found.seq !== Number(match[1])) throw fail('journal');
			head = key;
			break;
		}
		if (keys.length && !found) throw fail('storage');
		state = found || fresh();
		resetStateDeltas(state);
		filesJsonCache = buildFilesJson(state.files);
		baseJsonCache = {map: state.base, text: JSON.stringify(state.base)};
		stateJson = assembleJournalJson(state, filesJsonCache.text, baseJsonCache.text);
		cachedStatusState = null;
		for (const id of new Set([...Object.values(state.files), ...Object.values(state.base).map(row => row.hash)])) if (!inventory.has(ROOT + 'bytes/' + id)) throw fail('storage');
		const operations = [...Object.values(state.pending), ...Object.values(state.outcomes).map(row => row.operation), ...(state.batch?.operations || []).map(row => row.operation)];
		for (const id of new Set(operations.flatMap(operationHashes))) await readBlob(id);
		reload = false; fault = null;
	}
	async function change(update) {
		const result = queue.then(async () => {
			if (reload) await open();
			const next = cloneState(state, true);
			let rawFiles = null, rawBase = null, filesStructChanged = false, baseTouched = false;
			const dirtyFiles = new Set(), structKeys = new Set();
			next.files = new Proxy(state.files, {
				get(t, prop) { return Reflect.get(rawFiles || t, prop, rawFiles || t); },
				has(t, prop) { return Reflect.has(rawFiles || t, prop); },
				ownKeys(t) { return Reflect.ownKeys(rawFiles || t); },
				getOwnPropertyDescriptor(t, prop) { return Reflect.getOwnPropertyDescriptor(rawFiles || t, prop); },
				set(t, prop, val) {
					if (!rawFiles) rawFiles = {...t};
					if (!Object.hasOwn(rawFiles, prop)) structKeys.add(prop);
					if (typeof prop !== 'string' || !Object.hasOwn(rawFiles, prop) || typeof val !== 'string' || val.length !== 64 || !/^[0-9a-f]{64}$/.test(val)) {
						filesStructChanged = true;
					} else {
						dirtyFiles.add(prop);
					}
					rawFiles[prop] = val;
					return true;
				},
				deleteProperty(t, prop) {
					if (!Object.hasOwn(rawFiles || t, prop)) return true;
					if (!rawFiles) rawFiles = {...t};
					structKeys.add(prop);
					filesStructChanged = true;
					delete rawFiles[prop];
					return true;
				},
			});
			next.base = new Proxy(state.base, {
				get(t, prop) { return Reflect.get(rawBase || t, prop, rawBase || t); },
				has(t, prop) { return Reflect.has(rawBase || t, prop); },
				ownKeys(t) { return Reflect.ownKeys(rawBase || t); },
				getOwnPropertyDescriptor(t, prop) { return Reflect.getOwnPropertyDescriptor(rawBase || t, prop); },
				set(t, prop, val) {
					if (!rawBase) rawBase = {...t};
					baseTouched = true;
					rawBase[prop] = val;
					return true;
				},
				deleteProperty(t, prop) {
					if (!Object.hasOwn(rawBase || t, prop)) return true;
					if (!rawBase) rawBase = {...t};
					baseTouched = true;
					delete rawBase[prop];
					return true;
				},
			});
			await update(next);
			if (next.files[CARDS] !== state.files[CARDS]) await deriveCardParts(next);
			next.files = rawFiles || state.files;
			next.base = rawBase || state.base;
			next.seq = state.seq;
			let nextFilesCache;
			if (!rawFiles && filesJsonCache.map === state.files) {
				nextFilesCache = filesJsonCache;
			} else if (!filesStructChanged && dirtyFiles.size <= 8 && filesJsonCache.map === state.files && filesJsonCache.spans) {
				let fText = filesJsonCache.text, ok = true;
				for (const k of dirtyFiles) {
					const pos = filesJsonCache.spans.get(k);
					if (pos === undefined) { ok = false; break; }
					fText = fText.slice(0, pos) + next.files[k] + fText.slice(pos + 64);
				}
				nextFilesCache = ok ? {map: next.files, text: fText, spans: filesJsonCache.spans} : buildFilesJson(next.files);
			} else {
				nextFilesCache = buildFilesJson(next.files);
			}
			const nextBaseCache = !baseTouched && baseJsonCache.map === state.base
				? baseJsonCache
				: {map: next.base, text: JSON.stringify(next.base)};
			const candidateJson = assembleJournalJson(next, nextFilesCache.text, nextBaseCache.text);
			if (candidateJson === (stateJson ??= JSON.stringify(state))) return;
			const oldPrefix = `{"version":1,"seq":${state.seq},`;
			next.seq = ++serial;
			const finalJson = candidateJson.startsWith(oldPrefix)
				? `{"version":1,"seq":${next.seq},` + candidateJson.slice(oldPrefix.length)
				: assembleJournalJson(next, nextFilesCache.text, nextBaseCache.text);
			const bytes = te.encode(finalJson);
			const key = ROOT + 'journal/' + String(next.seq).padStart(16, '0') + '-' + await hash(bytes);
			await disk.put(key, bytes, next);
			if (!same(await disk.get(key), bytes)) throw fail('storage');
			const previous = head;
			const row = {fileAdds: [], fileRemoves: [], pendingAdds: [], pendingRemoves: []};
			for (const k of structKeys) {
				const was = Object.hasOwn(state.files, k), now = Object.hasOwn(next.files, k);
				if (now && !was) row.fileAdds.push(k); else if (was && !now) row.fileRemoves.push(k);
			}
			for (const k of Object.keys(state.pending)) if (!Object.hasOwn(next.pending, k)) row.pendingRemoves.push(k);
			for (const k of Object.keys(next.pending)) if (!Object.hasOwn(state.pending, k)) row.pendingAdds.push(k);
			if (stateSeq.get(state) === stateDeltas.base + stateDeltas.rows.length) { stateDeltas.rows.push(row); stateSeq.set(next, stateDeltas.base + stateDeltas.rows.length); }
			else resetStateDeltas(next);
			if (stateDeltas.rows.length > 65536) resetStateDeltas(next);
			state = next; stateJson = finalJson; filesJsonCache = nextFilesCache; baseJsonCache = nextBaseCache; cachedStatusState = null; head = key;
			if (previous) await disk.delete(previous);
		});
		queue = result.catch(error => { reload = true; fault = error.code || 'storage'; });
		return result;
	}
	let coalesced = null;
	function batchChange(update) {
		return new Promise((resolve, reject) => {
			if (!coalesced) {
				const batch = coalesced = [];
				change(async next => { coalesced = null; for (const item of batch) await item.update(next); })
					.then(() => { for (const item of batch) item.resolve(); }, error => { for (const item of batch) item.reject(error); });
			}
			coalesced.push({update, resolve, reject});
		});
	}
	let derivedCards = null;
	async function deriveCardParts(next) {
		const id = next.files[CARDS], had = Object.keys(next.files).filter(cardPart);
		if (!id) { for (const name of had) delete next.files[name]; return; }
		let parts;
		try { parts = splitCards(cards(await readBlob(id))); }
		catch (error) { if (['newer', 'unreadable'].includes(error?.code)) return; throw error; }
		for (const name of had) if (!parts.has(name) && (next.base[name] || next.pending[name])) parts.set(name, cardPartText(name, {notes: {}}));
		const ids = new Map();
		for (const [name, text] of parts) {
			const known = derivedCards?.get(name), part = known?.text === text ? known.id : await blob(te.encode(text));
			ids.set(name, {text, id: part});
			if (next.files[name] !== part) next.files[name] = part;
		}
		for (const name of had) if (!parts.has(name)) delete next.files[name];
		derivedCards = ids;
	}
	const mark = (next, name) => { if (!store || !ignoredPath(name)) next.last = store ? 'waiting' : 'saved'; delete next.holds[name]; inspected.delete(name); };
	async function moveCards(next, from, to, said, over = false) {
		if (!next.files[CARDS]) return;
		let value, own;
		try { value = cards(await readBlob(next.files[CARDS])); }
		catch (error) { if (['newer', 'unreadable'].includes(error?.code)) return; throw error; }
		if (!Object.hasOwn(value.notes, from)) return;
		const theirs = said && value.notes[to]?.was?.file === from;
		if (!over && !theirs && Object.hasOwn(value.notes, to) && !equal(value.notes[to], value.notes[from])) throw fail('taken', CARDS);
		if (!theirs) {
			let marks = cardMarks(from, value.notes[from]);
			if (said && !cleanMarks(value.notes[from].marks).length && Object.entries(value.notes).some(([name, row]) => name !== from && name !== to && cardMarks(name, row).some(mark => marks.includes(mark)))) marks = [markOf(JSON.stringify(said))];
			const {was, marks: _had, ...card} = value.notes[from];
			value.notes[to] = {...card, ...(said || was ? {was: said || was} : {}), marks}; own = marks;
		}
		delete value.notes[from];
		next.files[CARDS] = await blob(te.encode(JSON.stringify(value)));
		return own;
	}
	async function save(name, bytes) {
		path(name); bytes = bytes.slice();
		return change(async next => { if (next.excluded[name]) throw fail('locked', name); next.files[name] = await blob(bytes); delete next.merges[name]; mark(next, name); });
	}
	function discardTrashedMoves(next) {
		if (next.batch) return;
		next.moves = next.moves.filter(({from, to}) => {
			if (next.files[to] || next.pending[from] || next.pending[to]) return true;
			if (next.holds[to] === 'changed') delete next.holds[to];
			return false;
		});
	}
	async function remove(name) {
		path(name);
		return change(next => {
			delete next.files[name]; discardTrashedMoves(next);
			mark(next, name);
		});
	}
	async function rename(from, to, {unseen = false} = {}) {
		path(from); path(to);
		if (from === to) return;
		return change(async next => {
			if (!next.files[from]) throw fail('missing', from);
			if (unseen && next.files[to] && next.files[to] === next.base[to]?.hash && !next.pending[to]) { delete next.files[to]; delete next.base[to]; delete next.merges[to]; }
			if (next.files[to]) throw fail('taken', to);
			const at = now(), had = await moveCards(next, from, to, next.base[from] && {file: from, hash: next.base[from].hash, at}, unseen);
			const marks = fold(from) === fold(to) ? null : had;
			next.files[to] = next.files[from]; delete next.files[from];
			if (next.merges[from]) { next.merges[to] = next.merges[from]; delete next.merges[from]; }
			const move = next.moves.find(row => row.to === from);
			if (move && move.from === to && !move.native) next.moves.splice(next.moves.indexOf(move), 1);
			else if (move) Object.assign(move, {to, at, ...(marks ? {marks} : {})});
			else if (next.base[from] || next.pending[from]) next.moves.push({from, to, at, ...(marks ? {marks} : {})});
			mark(next, from); mark(next, to);
		});
	}
	async function attach(note, file, bytes) {
		path(note);
		if (!/\.md$/i.test(note)) throw fail('attachment', note);
		bytes = bytes.slice();
		return change(async next => {
			if (!next.files[note]) throw fail('missing', note);
			const id = await blob(bytes);
			let value = null;
			if (next.files[CARDS]) value = cards(await readBlob(next.files[CARDS]));
			let text;
			const stored = await readBlob(next.files[note]);
			try { text = canonicalNote(td.decode(stored)); } catch { throw fail('unreadable', note); }
			const format = unsupportedNoteFormat(text);
			if (format) throw fail(format, note);
			const names = Object.keys(next.files), linked = filesOf(text, note).map(row => row.path);
			const folder = value?.notes[note]?.files || linked.map(row => row.slice(0, row.lastIndexOf('/'))).find(row => row === noteFolder(note)) ||
				noteFolder(note, names.filter(row => row.includes('/')).map(row => row.slice(0, row.lastIndexOf('/'))));
			const kept = names.find(row => row === folder + '/' + file && next.files[row] === id);
			const name = path(kept || noteFilePath(folder, file, names));
			if (!linked.includes(name)) next.files[note] = await blob(te.encode(addSiblingLinkLine(text, '[' + escapeImageAlt(file) + '](' + fileHref(note, name) + ')')));
			next.files[name] = id; mark(next, name);
		});
	}
	function status() {
		const attention = [...new Map(Object.entries(state.holds).map(([name, reason]) => [cardPart(name) ? CARDS : name, reason]))].map(([name, reason]) => ({name, reason}));
		if (fault) attention.push({name: '', reason: fault});
		if (cachedStatusState !== state) {
			const fKeys = Object.keys(state.files);
			let diff = false;
			for (let i = 0; i < fKeys.length; i++) {
				const name = fKeys[i];
				if (name !== CARDS && !ignoredPath(name) && state.base[name]?.hash !== state.files[name]) { diff = true; break; }
			}
			if (!diff) {
				const bKeys = Object.keys(state.base);
				for (let i = 0; i < bKeys.length; i++) {
					const name = bKeys[i];
					if (!ignoredPath(name) && !state.files[name]) { diff = true; break; }
				}
			}
			cachedFilesDiff = diff;
			cachedStatusState = state;
		}
		const waiting = (running && state.last !== 'synced') || state.refusal && !state.head || Object.keys(state.pending).length || state.moves.length || cachedFilesDiff;
		return {state: attention.length ? attention.every(row => ['offline', 'network', 'timeout', 'rate', 'server', 'busy'].includes(row.reason)) ? 'waiting' : 'attention' : store ? waiting ? 'waiting' : state.last : 'saved', attention};
	}
	async function files() {
		await queue;
		const out = {};
		for (const [name, id] of Object.entries(state.files)) if (!cardPart(name)) Object.defineProperty(out, name, {value: await readBlob(id), enumerable: true});
		return out;
	}
	const hold = (name, reason) => change(next => { next.holds[name] = reason; next.last = 'waiting'; });
	const agree = (name, row) => {
		if (row.redacted) throw fail('readback', name);
		if ((state.base[name] === row || equal(state.base[name], row)) ) return;
		return change(next => { next.base[name] = {...row}; });
	};
	const signed = async id => Boolean(id) && isSigned(td.decode(await readBlob(id))), signedAny = async (...ids) => { for (const id of ids) if (await signed(id)) return true; return false; };
	const writtenOn = (text, more) => {
		let head = 0, tail = 0;
		while (head < text.length && text[head] === more[head]) head++;
		while (tail < text.length - head && text.at(-1 - tail) === more.at(-1 - tail)) tail++;
		return head + tail === text.length;
	};
	async function mergeNote(name, base, local, peer, device = label || state.device, peerDevice = '') {
		const theirsId = typeof peerDevice === 'string' && DEVICE_ID_RE.test(peerDevice) && peerDevice !== device && peerDevice !== 'files' ? peerDevice : 'files';
		if (await signedAny(base, local, peer)) throw fail('conflict', name);
		const ours = td.decode(await readBlob(local)), theirs = td.decode(await readBlob(peer));
		const result = !base && writtenOn(ours, theirs) ? {text: theirs, conflicts: []} : mergeText(base ? td.decode(await readBlob(base)) : null, ours, theirs, {oursId: device, theirsId});
		return {hash: await blob(te.encode(result.text), name), conflicts: result.conflicts, ...(theirsId !== 'files' ? {peerDevice: theirsId} : {})};
	}
	const unseen = (journal, name, op) => op.kind === 'put' && op.merge && isNoteFile(name) && !journal.files[name] && !journal.moves.some(move => move.from === name);
	const agreedHere = (next, name, op) => { if (next.base[name]) next.base[name] = {hash: op.merge.from, rev: next.base[name].rev}; };
	const lines = text => text.split(/\r?\n/).map(line => line.trim()).filter(line => /[\p{L}\p{N}]/u.test(line)), linesOf = async id => lines(new TextDecoder().decode(await readBlob(id)));
	async function confirm(ids, update) {
		if (!Object.values(state.pending).some(op => op.merge && ids.includes(op.id))) return batchChange(update);
		const currentName = (journal, name) => journal.moves.find(move => move.from === name)?.to || name;
		for (;;) {
			await queue;
			const drafts = [];
			for (const [name, op] of Object.entries(state.pending)) {
				if (!op.merge || !ids.includes(op.id)) continue;
				await admission();
				const target = currentName(state, name), local = state.files[target], base = state.base[name]?.hash;
				const input = local === op.hash ? op.merge.from : local;
				let result = null, heldReason = null;
				if (input) try { result = await mergeNote(target, base, input, op.merge.peer, op.merge.device, op.merge.peerDevice); }
				catch (error) { if (!['conflict', 'newer', 'unreadable'].includes(error?.code)) throw error; heldReason = error.code; }
				drafts.push({name, target, id: op.id, local, base, result, heldReason});
			}
			if (!drafts.length) return change(update);
			let changed;
			await change(async next => {
				changed = drafts.some(row => next.pending[row.name]?.id !== row.id || currentName(next, row.name) !== row.target ||
					next.files[row.target] !== row.local || next.base[row.name]?.hash !== row.base);
				if (changed) return;
				await admission();
				if (store.place !== next.place) throw fail('destination');
				await update(next);
				for (const {target, result, heldReason} of drafts) {
					if (heldReason) { next.holds[target] = heldReason; next.last = 'waiting'; }
					else if (result) { next.files[target] = result.hash; next.merges[target] = result; }
				}
			});
			if (!changed) return;
		}
	}
	async function settle(receipt) {
		if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw fail('receipt');
		const {id, rev, sha256, reason} = receipt, kept = Object.hasOwn(receipt, 'reason');
		if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) || Object.keys(receipt).sort().join(',') !== (kept ? 'id,reason' : 'id,rev,sha256') ||
			(kept ? !revision(reason) : !(rev === null && sha256 === null) && (!revision(rev) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)))) throw fail('receipt');
		const value = kept ? {id, reason} : {id, rev, sha256};
		await confirm(kept ? [] : [id], async next => {
			const guard = async () => { await admission(); if (!store || typeof next.place !== 'string' || !next.place || store.place !== next.place) throw fail('destination'); };
			await guard();
			if (kept && reason === 'head_changed' && next.batch?.expectedHead && next.batch.operations.some(row => row.operation.id === id) && next.refusal?.id !== next.batch.id) throw fail('batch_receipt');
			if (!kept && next.batch?.expectedHead && next.batch.operations.some(row => row.operation.id === id) && next.publication?.id !== next.batch.id) throw fail('batch_receipt');
			if (next.outcomes[id]) { if (!equal(next.outcomes[id].receipt, value)) throw fail('receipt'); return; }
			const [name, operation] = Object.entries(next.pending).find(([, row]) => row.id === id) || [];
			if (!operation || !['put', 'remove'].includes(operation.kind) ||
				!(operation.ifAbsent === true && operation.ifRev === undefined || operation.ifAbsent === undefined && revision(operation.ifRev)) || operation.kind === 'remove' && operation.ifAbsent ||
				!kept && (operation.kind === 'put' ? sha256 !== operation.hash || !revision(rev) : rev !== null || sha256 !== null)) throw fail('receipt');
			const bytes = await readBlob(operation.hash);
			await guard();
			next.outcomes[id] = {name, operation, receipt: value, disposition: kept ? 'kept' : 'verified', acknowledged: false};
			delete next.pending[name];
			if (kept) {
				next.holds[name] = reason;
				if (reason === 'conflict' && next.batch?.expectedHead) { delete next.head; delete next.base[name]; next.moves = next.moves.filter(move => move.from !== name && move.to !== name); }
			} else {
				if (operation.kind !== 'put') delete next.base[name];
				else if (unseen(next, name, operation)) agreedHere(next, name, operation);
				else next.base[name] = {hash: operation.hash, rev, size: bytes.length, ...await noteFacts(name, operation.hash, bytes)};
				if (['offline', 'network', 'timeout', 'transfer', 'readback', 'browser_blocked', 'reply_unreadable', 'cookies_blocked'].includes(next.holds[name])) delete next.holds[name];
			}
			next.last = 'waiting';
		});
		return acknowledge();
	}
	const sameProof = (kept, proof, rows) => { if (kept[rows]) return equal(kept, proof); const {[rows]: _rows, ...rest} = proof; return equal(kept, rest); };
	async function settleBatch(envelope) {
		let proof;
		try { proof = structuredClone(envelope); } catch { throw fail('batch_receipt'); }
		if (!proof || Object.keys(proof).sort().join(',') !== 'commit,expectedHead,id,place,receipts,tree' ||
			!headRevision(proof.commit) || !headRevision(proof.tree) || !headRevision(proof.expectedHead) || proof.commit === proof.expectedHead || !Array.isArray(proof.receipts)) throw fail('batch_receipt');
		await confirm(proof.receipts.map(row => row?.id), async next => {
			await admission();
			if (!store || store.place !== next.place || proof.place !== next.place) throw fail('batch_receipt');
			if (next.publication?.id === proof.id) { if (!sameProof(next.publication, proof, 'receipts')) throw fail('batch_receipt'); return; }
			const batch = next.batch;
			if (!batch || proof.id !== batch.id || proof.place !== batch.place || proof.expectedHead !== batch.expectedHead || proof.receipts.length !== batch.operations.length) throw fail('batch_receipt');
			const verified = [];
			for (let index = 0; index < batch.operations.length; index++) {
				const {name, operation} = batch.operations[index], receipt = proof.receipts[index];
				if (!receipt || Object.keys(receipt).sort().join(',') !== 'id,rev,sha256' || receipt.id !== operation.id ||
					next.pending[name] && (!equal(next.pending[name], operation) || next.excluded[name]) || next.outcomes[operation.id] && (next.pending[name] || next.outcomes[operation.id].disposition !== 'kept')) throw fail('batch_receipt');
				const bytes = await readBlob(operation.hash);
				if (operation.kind === 'put' ? receipt.sha256 !== operation.hash || receipt.rev !== await gitRevision(bytes) :
					receipt.rev !== null || receipt.sha256 !== null || operation.ifRev !== await gitRevision(bytes)) throw fail('batch_receipt');
				verified.push({name, operation, receipt, size: bytes.length});
			}
			await admission(); if (store.place !== next.place) throw fail('destination');
			next.publication = proof;
			next.head = {place: next.place, observed: batch.observedHead, current: proof.commit};
			for (const {name, operation, receipt, size} of verified) {
				if (next.outcomes[operation.id]) continue;
				next.outcomes[operation.id] = {name, operation, receipt, cohort: batch.id, disposition: 'verified', acknowledged: typeof store.acknowledgeOutbox !== 'function'};
				if (!next.pending[name]) continue;
				delete next.pending[name];
				if (unseen(next, name, operation)) { agreedHere(next, name, operation); continue; }
				if (operation.kind === 'put') next.base[name] = {hash: operation.hash, rev: receipt.rev, size}; else delete next.base[name];
				if (operation.kind === 'remove') next.moves = next.moves.filter(move => move.from !== name || !verified.some(row => row.name === move.to && row.operation.kind === 'put'));
				if (['offline', 'network', 'timeout', 'transfer', 'readback', 'unconfirmed', 'browser_blocked', 'reply_unreadable', 'cookies_blocked'].includes(next.holds[name])) delete next.holds[name];
			}
			if (['offline', 'network', 'timeout', 'transfer', 'readback', 'unconfirmed', 'batch_receipt', 'browser_blocked', 'reply_unreadable', 'cookies_blocked'].includes(next.holds[''])) delete next.holds[''];
			next.last = 'waiting';
		});
		return typeof store.acknowledgeOutbox === 'function' ? acknowledge() : status();
	}
	async function settleBatchRefusal(envelope, originalDispatch = false) {
		let proof;
		try { proof = structuredClone(envelope); } catch { throw fail('batch_receipt'); }
		if (!proof || Object.keys(proof).sort().join(',') !== 'evidence,expectedHead,id,operations,place,reason' ||
			proof.reason !== 'head_changed' || proof.evidence !== 'preflight' || !headRevision(proof.expectedHead) || !Array.isArray(proof.operations)) throw fail('batch_receipt');
		await change(async next => {
			await admission();
			if (!store || store.place !== next.place || proof.place !== next.place) throw fail('batch_receipt');
			if (next.refusal?.id === proof.id) { if (!sameProof(next.refusal, proof, 'operations')) throw fail('batch_receipt'); return; }
			const batch = next.batch;
			if (!batch || proof.id !== batch.id || proof.place !== batch.place || proof.expectedHead !== batch.expectedHead ||
				!batch.operations.length || proof.operations.length !== batch.operations.length ||
				(typeof store.commitBatch === 'function' ? !originalDispatch || !batch.attempted : typeof store.batchRefusals !== 'function')) throw fail('batch_receipt');
			for (let index = 0; index < batch.operations.length; index++) {
				const {name, operation} = batch.operations[index], member = proof.operations[index];
				if (!member || Object.keys(member).sort().join(',') !== 'id,sha256' || member.id !== operation.id || member.sha256 !== operation.hash ||
					next.pending[name] && (!equal(next.pending[name], operation) || next.excluded[name]) || next.outcomes[operation.id]) throw fail('batch_receipt');
				await readBlob(operation.hash);
			}
			await admission(); if (store.place !== next.place) throw fail('destination');
			next.refusal = proof;
			for (const {name, operation} of batch.operations) {
				next.outcomes[operation.id] = {name, operation, receipt: {id: operation.id, reason: 'head_changed'}, cohort: batch.id,
					disposition: 'kept', acknowledged: typeof store.acknowledgeOutbox !== 'function'};
				delete next.pending[name];
			}
			for (const [name, row] of Object.entries(next.pending)) if (row.atomic) delete next.pending[name];
			delete next.head;
			next.last = 'waiting';
		});
		return typeof store.acknowledgeOutbox === 'function' ? acknowledge() : status();
	}
	async function retire(ids) {
		if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id))) throw fail('receipt');
		if (acknowledging) await acknowledging.catch(() => {});
		await change(async next => {
			if (!store || !next.place || store.place !== next.place) throw fail('destination');
			for (const id of new Set(ids)) {
				let outcome = next.outcomes[id];
				if (outcome?.acknowledged) continue;
				const [name, operation] = Object.entries(next.pending).find(([, row]) => row.id === id) || [];
				if (!outcome && !operation) throw fail('receipt');
				outcome ||= {name, operation, acknowledged: false};
				await readBlob(outcome.operation.hash);
				if (store.place !== next.place) throw fail('destination');
				next.outcomes[id] = {...outcome, receipt: {id, reason: 'retired'}, disposition: 'kept'};
				if (operation) delete next.pending[name];
				next.holds[outcome.name] = 'retired'; next.last = 'waiting';
			}
		});
		return acknowledge();
	}
	function acknowledge() {
		if (acknowledging) return acknowledging;
		acknowledging = (async () => {
			for (;;) {
				await change(() => {});
				const [id, outcome] = Object.entries(state.outcomes).find(([, row]) => !row.acknowledged) || [];
				if (!outcome) return status();
				await readBlob(outcome.operation.hash);
				if (!store || store.place !== state.place) throw fail('destination');
				if (outcome.cohort && outcome.disposition === 'verified' && state.publication?.id !== outcome.cohort) throw fail('batch_receipt');
				if (outcome.cohort && outcome.receipt.reason === 'head_changed' && state.refusal?.id !== outcome.cohort) throw fail('batch_receipt');
				if (typeof store.acknowledgeOutbox !== 'function') throw fail('outbox');
				if (await store.acknowledgeOutbox(id, outcome.operation.hash, outcome.disposition) !== true) throw fail('acknowledgment');
				await change(next => { if (!equal(next.outcomes[id], outcome)) throw fail('changed'); next.outcomes[id].acknowledged = true; });
			}
		})().finally(() => { acknowledging = null; });
		return acknowledging;
	}
	const noteEmbed = (link, dest) => link.kind === 'embed' && (!/\.[a-z0-9]{1,16}$/i.test(dest) || /\.md$/i.test(dest));
	function unsupportedNoteFormat(text) {
		if (!text.includes('md-comments:') && !text.includes('note-conflict:')) return null;
		ensureMarkdownParser();
		const parser = markdownParser(), offset = markdownBodyOffset(text);
		let newer = false;
		eachBlockWindow(text, offset, parser, {}, ({tokens, lineStart}) => {
			for (const token of tokens) {
				if (newer || token.type !== 'html_block' || !token.map || token.level !== 0) continue;
				const raw = text.slice(lineStart(token.map[0]), lineStart(token.map[1]) ?? text.length);
				if (/^(<!-- md-comments:[^\r\n]*? -->)(?:\r\n|\n|\r)?$/.test(raw) && !raw.startsWith(COMMENT_MARKER)) newer = true;
				else if (/^ {0,3}<!--\s*\/?note-conflict:(?!v1(?:\s|-->))[A-Za-z0-9._-]+/i.test(raw)) newer = true;
			}
		}, true);
		return newer ? 'newer' : null;
	}
	async function noteFacts(name, id, bytes) {
		if (!/\.md$/i.test(name)) return {};
		const hasMedia = p => Boolean(state.files[p] || state.base[p] || activeCensus?.has(p));
		const stale = note => [...(note?.external || []), ...(note?.absent || [])].some(e => typeof e === 'string' && (hasMedia(e) || !e.includes('/') && (hasMedia('attachments/' + e) || hasMedia('audio/' + e))));
		const known = state.base[name];
		if (known?.hash === id && Array.isArray(known.note?.external) && !stale(known.note)) return {note: known.note};
		if (inspected.get(name)?.hash !== id || stale(inspected.get(name)?.note)) {
			const body = bytes || await readBlob(id);
			let note, text;
			try { text = canonicalNote(td.decode(body)); }
			catch { note = {error: 'unreadable'}; }
			if (!note) try {
				const format = unsupportedNoteFormat(text);
				if (format) throw fail(format, name);
				const external = new Set(), absent = new Set();
				const links = scanLinks(text).flatMap(link => {
					if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link.dest)) return [];
					const file = linkedFile(link, name, hasMedia);
					if (file && (expectsFile(name, file) || hasMedia(file))) return [path(file)];
					if (file && !link.image && !['audio', 'video', 'source'].includes(link.tag)) { absent.add(file); return []; }
					const resolved = resolveAssetPath(name, link.dest), dest = resolved.path || '';
					if (['audio', 'video', 'source'].includes(link.tag)) throw fail('attachment', name);
					if (link.image && !noteEmbed(link, dest)) external.add(resolved.outside ? link.dest : dest);
					return [];
				});
				const form = links.some(file => !inFixedFolder(file)) ? renamedForm(text, name) : text;
				note = {links, external: [...external], ...(absent.size ? {absent: [...absent]} : {}), ...(form !== text ? {form: await hash(te.encode(form))} : {}), conflicts: inspectTextConflicts(text).length > 0};
			} catch (error) {
				note = {error: error.code || 'transfer'};
			}
			inspected.set(name, {hash: id, note});
		}
		return {note: inspected.get(name).note};
	}
	const wordsOf = row => row.note?.form || row.hash, sameWords = (a, b) => a.hash === b.hash || wordsOf(a) === wordsOf(b);
	async function scanNote(name, id) {
		const {note} = id ? await noteFacts(name, id) : {};
		if (note?.error) throw fail(note.error, name);
		return note || {links: [], external: []};
	}
	async function verifySettingsAsset(name, id, bytes = null) {
		const expectedSha = name.slice(SETTINGS_AREA.length + 1);
		if (id !== expectedSha) throw fail('unreadable', name);
		const body = bytes || await readBlob(id);
		try { await decodePersonalAssetBlob(expectedSha, body); }
		catch { throw fail('unreadable', name); }
	}
	async function settingsExternalLinks(id) {
		const parsed = await settings(await readBlob(id), {allowExternal: true});
		return (parsed.external || []).map(sha => SETTINGS_AREA + '/' + sha);
	}
	async function links(name, id, allowed = null) {
		if (name === SETTINGS) return settingsExternalLinks(id);
		const note = await scanNote(name, id);
		if (note.external?.length) {
			const move = state.moves.find(row => row.to === name);
			const refs = allowed || [state.base[name]?.hash, move && state.base[move.from]?.hash];
			const permitted = new Set();
			for (const ref of refs) if (ref) for (const item of (await scanNote(name, ref)).external || []) permitted.add(item);
			for (const item of note.external) if (!permitted.has(item)) throw fail('attachment', name);
		}
		return note.links;
	}
	const batchIntent = next => hash(te.encode(JSON.stringify([next.files, next.moves, next.excluded])));
	const operation = (name, row) => {
		const [area, leaf] = placed(name);
		return {id: row.id, op: row.kind, name: leaf, area: area || 'notes',
			sha256: row.hash, condition: row.ifAbsent ? {ifAbsent: true} : {ifRev: row.ifRev}, dependencies: row.dependencies || []};
	};
	function batchHead(next, place, offered = store.observedHead) {
		if (offered !== undefined && offered !== null && !headRevision(offered)) throw fail('head');
		if (next.head && (next.head.place !== place || !headRevision(next.head.current) || !headRevision(next.head.observed))) throw fail('head');
		if (!next.head && next.refusal) throw fail('head');
		if (!next.head && offered) {
			if (Object.keys(next.base).length) throw fail('head');
			next.head = {place, observed: offered, current: offered};
		}
		if (!next.head) throw fail('head');
		return {expectedHead: next.head.current, observedHead: next.head.observed};
	}
	async function pack(entries) {
		const selected = []; let size = 0;
		for (const row of entries) {
			const length = await blobLength(row.operation.hash);
			if (selected.length && (selected.length === COHORT_OPERATIONS || size + length > COHORT_BYTES)) break;
			selected.push(row); size += length;
			if (size > COHORT_BYTES) break;
		}
		return selected;
	}
	async function cohortPayload(held) {
		const bodies = [], operations = [];
		for (const row of held.operations) { operations.push(operation(row.name, row.operation)); bodies.push(await readBlob(row.operation.hash)); }
		return {manifest: {id: held.id, place: held.place, expectedHead: held.expectedHead, operations}, bodies};
	}
	const dependenciesCurrent = (next, row) => (row.dependencies || []).every(dep => next.files[fullName(dep.area, dep.name)] === dep.sha256 && !next.excluded[fullName(dep.area, dep.name)]);
	const pendingCurrent = (next, {name, operation: row}) => !next.excluded[name] &&
		(row.kind === 'put' ? next.files[name] === (row.merge?.from || row.hash) : !next.files[name]) &&
		dependenciesCurrent(next, row);
	async function completeCohort() {
		const held = structuredClone(state.batch);
		if (!held?.expectedHead || typeof store.commitBatch !== 'function') return false;
		if (held.operations.every(row => state.outcomes[row.operation.id]?.acknowledged)) return true;
		const {manifest, bodies} = await cohortPayload(held);
		await admission(); if (store.place !== held.place || state.batch?.id !== held.id) throw fail('destination');
		let proof;
		const unsent = (unknown = false) => change(next => {
			if (next.batch?.id !== held.id) return;
			delete next.batch; delete next.head;
			if (unknown) for (const {name} of held.operations) { delete next.base[name]; next.moves = next.moves.filter(move => move.from !== name && move.to !== name); }
			for (const [name, row] of Object.entries(next.pending)) if (row.atomic) delete next.pending[name];
		});
		const locked = held.operations.some(row => !state.pending[row.name]);
		const commit = async () => {
			try { return await store.commitBatch(manifest, bodies); }
			catch (error) {
				if (error?.uncommitted === true && typeof store.acknowledgeOutbox !== 'function') await unsent();
				throw error;
			}
		};
		if (held.attempted) {
			if (typeof store.readBatch === 'function') proof = await store.readBatch(manifest, bodies);
			if (proof === null) { await unsent(true); return false; }
			if (proof === undefined) { await hold('', 'unconfirmed'); return false; }
			if (!proof && locked) { await unsent(); return false; }
			if (!proof) proof = await commit();
			if (proof?.reason === 'head_changed') {
				const late = await store.readBatch(manifest, bodies);
				if (late === null) { await unsent(true); return false; }
				proof = late || proof;
			}
		} else {
			if (locked || !equal(held.intent, await batchIntent(state))) { await unsent(); return false; }
			let nameError;
			await change(async next => {
				if (!equal(next.batch, held) || !equal(held.intent, await batchIntent(next)) || held.operations.some(row => next.excluded[row.name] || !equal(next.pending[row.name], row.operation))) throw fail('batch_pending');
				const names = new Set(held.operations.flatMap(row => [row.name, ...(row.operation.dependencies || []).map(dep => fullName(dep.area, dep.name))]));
				nameError = holdNameRefusals(next, names, false);
				if (nameError) return;
				await admission(); if (store.place !== held.place) throw fail('destination');
				next.batch.attempted = true;
			});
			if (nameError) throw nameError;
			await admission(); if (store.place !== held.place) throw fail('destination');
			proof = await commit();
		}
		if (proof?.reason === 'head_changed') { await settleBatchRefusal(proof, true); return false; }
		await settleBatch(proof);
		return true;
	}
	async function batch() {
		if (running) throw fail('busy');
		inspected.clear(); blobSizes.clear();
		let held, nameError;
		await change(async next => {
			await admission();
			const place = store?.place;
			if (typeof place !== 'string' || !place || next.place !== null && next.place !== place) throw fail('destination');
			for (const [k, v] of Object.entries(next.holds)) if (v === 'dependencies') delete next.holds[k];
			const names = new Set([...Object.keys(next.files), ...Object.keys(next.base), ...Object.keys(next.pending)]);
			nameError = holdNameRefusals(next, names);
			const queued = new Set();
			if (next.batch?.operations.some(({operation: row}) => !next.outcomes[row.id]?.acknowledged)) for (const row of next.batch.operations) {
				queued.add(row.name); for (const dep of row.operation.dependencies || []) queued.add(fullName(dep.area, dep.name));
			}
			const queuedError = holdNameRefusals(next, queued, false); nameError ||= queuedError;
			if (nameError) return;
			const intent = await batchIntent(next);
			if (next.batch) {
				const previous = next.batch;
				if (next.refusal?.id === previous.id) {
					if (previous.operations.some(({operation: row}) => !next.outcomes[row.id]?.acknowledged)) throw fail('batch_pending');
					delete next.batch; held = null; return;
				}
				const unsent = previous.operations.every(({operation: row}) => {
					const outcome = next.outcomes[row.id];
					return outcome?.disposition === 'kept' && outcome.receipt.reason === 'never_dispatched' && outcome.acknowledged;
				});
				if (!unsent && previous.operations.some(({operation: row}) => next.outcomes[row.id]?.disposition === 'kept')) throw fail('batch_pending');
				if (previous.operations.some(({operation: row}) => !next.outcomes[row.id]?.acknowledged)) {
					if (equal(previous.intent, intent)) { held = structuredClone(previous); return; }
					throw fail('batch_pending');
				}
				delete next.batch;
				if (unsent) for (const {name} of previous.operations) if (next.holds[name] === 'never_dispatched') delete next.holds[name];
				next.moves = next.moves.filter(move => next.base[move.from] || !unsent && next.base[move.to]?.hash !== next.files[move.to]);
				if (!unsent && !previous.more && !previous.operations.some(({operation: row}) => row.merge) && equal(previous.intent, intent)) { held = null; return; }
			}
			for (const [name, operation] of Object.entries(next.pending)) if (!operation.attempted && !pendingCurrent(next, {name, operation})) { delete next.pending[name]; next.last = 'waiting'; }
			discardTrashedMoves(next);
			next.moves = next.moves.filter(move => move.native || next.pending[move.from] || next.base[move.from] && (!next.files[move.from] || next.base[move.to]?.hash !== next.files[move.to]));
			if (Object.keys(next.pending).length) {
				const entries = Object.entries(next.pending).map(([name, operation]) => ({name, operation}));
				if (entries.some(({operation: row}) => atomic() ? !row.atomic : !courier() || !row.courier || row.attempted)) throw fail('pending');
				const rank = row => row.operation.kind === 'put' ? subArea(row.name) ? 0 : 1 : subArea(row.name) ? 3 : 2;
				entries.sort((a, b) => rank(a) - rank(b));
				const selected = await pack(entries), head = atomic() ? batchHead(next, place, null) : {};
				if (selected.some(row => !pendingCurrent(next, row))) throw fail('batch_pending');
				next.batch = {id: crypto.randomUUID().replaceAll('-', ''), place, ...head, ...(selected.length < entries.length ? {more: true} : {}), intent, operations: selected};
				held = structuredClone(next.batch); return;
			}
			if (Object.entries(next.holds).some(([name, reason]) => name || !['offline', 'network', 'timeout', 'server'].includes(reason))) throw fail('attention');
			const entries = [], linked = new Set(), dependencies = new Map();
			for (const [name, id] of Object.entries(next.files)) {
				if (ignoredPath(name) || name === CARDS || cardPart(name) && next.excluded[CARDS]) continue;
				if (next.excluded[name] || !await allows(name)) throw fail('locked', name);
				if (media(name)) {
					if (next.base[name]?.hash !== id) await blobLength(id);
					dependencies.set(name, []);
					continue;
				}
				if (settingsAsset(name)) {
					try {
						await verifySettingsAsset(name, id);
						dependencies.set(name, []);
					} catch (error) {
						if (['crash', 'cancelled', 'locked'].includes(error?.code)) throw error;
						next.holds[error.file || name] = error.code || 'unreadable'; next.last = 'waiting';
						nameError ||= error;
					}
					continue;
				}
				try {
					const body = await readBlob(id);
					if (cardPart(name)) partCards(name, body);
					if (name === SETTINGS) await settings(body, {allowExternal: true});
					if (/\.md$/i.test(name)) {
						const note = await scanNote(name, id);
						if (note.conflicts) throw fail('conflict', name);
					}
					const required = [];
					const move = next.moves.find(row => row.to === name);
					const refs = [next.base[name]?.hash, move && next.base[move.from]?.hash];
					for (const target of [...new Set(await links(name, id, refs))].sort()) {
						if (ignoredPath(target) || !next.files[target] || next.excluded[target] || !await allows(target)) throw fail('attachment', name);
						const depHash = next.files[target];
						if (settingsAsset(target)) await verifySettingsAsset(target, depHash);
						const depSize = next.base[target]?.hash === depHash && Number.isSafeInteger(next.base[target].size) ? next.base[target].size : await blobLength(depHash), [area, leaf] = placed(target);
						required.push({area, name: leaf, sha256: depHash, size: depSize});
						linked.add(target);
					}
					if (courier() && required.length > 64) throw fail('dependencies', name);
					dependencies.set(name, required);
				} catch (error) {
					if (['crash', 'cancelled', 'locked'].includes(error?.code)) throw error;
					next.holds[error.file || name] = error.code || 'transfer'; next.last = 'waiting';
					nameError ||= error;
				}
			}
			if (nameError) return;
			for (const move of next.moves) if (ignoredPath(move.from) || ignoredPath(move.to) || !next.base[move.from] || next.files[move.from] || !next.files[move.to] || next.base[move.to]) throw fail('rename', move.to);
			const nativeMoves = typeof store.enqueueBatch === 'function' && store.caseInsensitive !== false ? next.moves.filter(move => move.native || fold(move.from) === fold(move.to)) : [];
			for (const name of [...new Set([...Object.keys(next.files), ...Object.keys(next.base)])].sort()) {
				if (ignoredPath(name) || name === CARDS || cardPart(name) && next.excluded[CARDS] || nativeMoves.some(move => [move.from, move.to, move.native?.from, move.native?.to].includes(name))) continue;
				const local = next.files[name], old = next.base[name];
				if (local === old?.hash) continue;
				if (next.excluded[name] || !await allows(name)) throw fail('locked', name);
				if (cardPart(name) && !old && next.cardsRemote || old && !revision(old.rev)) throw fail('revision', name);
				if (local && old && subArea(name)) throw fail('conflict', name);
				if (!local && subArea(name) && linked.has(name)) throw fail('attachment', name);
				const id = local || old.hash; await blobLength(id);
				const prior = local && !old && Object.values(next.outcomes).findLast(row => row.name === name && row.operation.hash === id && row.receipt.reason === 'unconfirmed' && row.operation.ifAbsent);
				const row = {id: crypto.randomUUID().replaceAll('-', ''), kind: local ? 'put' : 'remove', hash: id,
					...(old ? {ifRev: old.rev} : {ifAbsent: true}), dependencies: local ? dependencies.get(name) : [],
					...(prior ? {retry: true, after: prior.operation.id} : {})};
				entries.push({name, operation: row});
			}
			if (!entries.length) { held = null; return; }
			if (!atomic() && !courier() && entries.length > COHORT_OPERATIONS) throw fail('batch_limit');
			const rank = row => row.operation.kind === 'put' ? subArea(row.name) ? 0 : 1 : subArea(row.name) ? 3 : 2;
			entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
			const selected = atomic() || courier() ? await pack(entries) : entries, head = atomic() ? batchHead(next, place) : {};
			for (const row of selected) next.pending[row.name] = row.operation;
			next.place = place; next.last = 'waiting';
			next.batch = {id: crypto.randomUUID().replaceAll('-', ''), place, ...head, ...(selected.length < entries.length ? {more: true} : {}), intent: await batchIntent(next), operations: selected};
			held = structuredClone(next.batch);
		});
		if (nameError) throw nameError;
		if (!held) return null;
		const operations = [];
		for (const row of held.operations) operations.push({operation: operation(row.name, row.operation), bytes: await readBlob(row.operation.hash)});
		await admission();
		const current = state, intent = await batchIntent(current);
		if (store.place !== held.place) throw fail('destination');
		if (state !== current || state.batch?.id !== held.id || !equal(held.intent, intent) || held.operations.some(row =>
			state.outcomes[row.operation.id]?.disposition === 'kept' || state.excluded[row.name] || row.operation.dependencies.some(dep => state.excluded[fullName(dep.area, dep.name)]))) throw fail('batch_pending');
		return {id: held.id, place: held.place, ...(held.expectedHead ? {expectedHead: held.expectedHead} : {}), operations};
	}
	async function ready(name, id) {
		for (const target of await links(name, id)) if (!state.files[target] || state.base[target]?.hash !== state.files[target] || state.holds[target]) throw fail('attachment', name);
	}
	async function run() {
		await queue;
		if (reload) await open();
		if (!store) return status();
		inspected.clear();
		const started = state.seq;
		const place = store.place;
		if (typeof place !== 'string' || !place || state.place !== null && state.place !== place) throw fail('destination');
		if (state.place === null) await change(next => { next.place = place; });
		const guard = async () => { await admission(); if (store.place !== place) throw fail('destination'); };
		const standing = new Set(state.batch?.operations.map(row => row.operation.id)), settled = new Set(Object.entries(state.outcomes)
			.filter(([id, row]) => row.acknowledged && (row.cohort || row.disposition === 'verified') && !standing.has(id)).map(([id]) => id));
		const returned = rows => { for (const {id} of rows) settled.delete(id); };
		if (typeof store.batchRefusals === 'function') { await guard(); for (const proof of await store.batchRefusals()) { returned(proof.operations); await settleBatchRefusal(proof); } }
		if (atomic() && typeof store.batchReceipts === 'function') { await guard(); for (const envelope of await store.batchReceipts()) { returned(envelope.receipts); await settleBatch(envelope); } }
		if (typeof store.receipts === 'function') { await guard(); for (const receipt of await store.receipts()) { returned([receipt]); await settle(receipt); } }
		if (typeof store.acknowledgeOutbox === 'function') await acknowledge();
		if (state.batch) {
			if (state.batch.expectedHead && typeof store.commitBatch === 'function' && !await completeCohort()) return status();
			if (state.batch.operations.some(({operation: row}) => !state.outcomes[row.id]?.acknowledged)) return status();
			await change(next => { const refused = next.refusal?.id === next.batch.id; delete next.batch; if (!refused) next.moves = next.moves.filter(move => next.base[move.from] || next.base[move.to]?.hash !== next.files[move.to]); });
		}
		const cardsHeld = () => Object.entries(state.holds).filter(([name]) => name === CARDS || cardPart(name)).map(([, reason]) => reason), heldBefore = cardsHeld();
		await change(next => {
			discardTrashedMoves(next);
			next.holds = {};
			for (const id of settled) delete next.outcomes[id];
			for (const row of Object.values(next.outcomes)) if (row.disposition === 'kept' && row.receipt.reason === 'too_large' &&
				row.operation.kind === 'put' && next.files[row.name] === row.operation.hash) next.holds[row.name] = 'too_large';
			holdNameRefusals(next, new Set([...Object.keys(next.files), ...Object.keys(next.base), ...Object.keys(next.pending)]));
			if (next.last !== 'synced') next.last = 'waiting';
		});
		const areas = new Map([['', store]]), remote = new KeyLogMap(), census = activeCensus = new Map(), refused = new Map(), incomplete = new Set();
		const ensureSettingsArea = () => {
			if (!areas.has(SETTINGS_AREA) && typeof store.area === 'function') areas.set(SETTINGS_AREA, store.area(SETTINGS_AREA));
		};
		const at = name => { const [area, leaf] = placed(name); return [areas.get(area), leaf]; };
		async function get(name) {
			providerPath(name);
			await guard();
			const [target, leaf] = at(name);
			if (!target) throw fail('area', name);
			const pending = state.pending[name], renamed = state.moves.some(move => move.from === name || move.to === name);
			const got = await target.get(leaf, pending ? {operationId: pending.id, after: pending.after, ...(renamed ? {renamed} : {})} : undefined);
			await guard();
			if (got === null) { remote.delete(name); return null; }
			if (!(got?.bytes instanceof Uint8Array) || typeof got.rev !== 'string' || !got.rev) throw fail('transfer', name);
			const listed = census.get(name);
			if (listed?.rev === got.rev && Number.isSafeInteger(listed.size) && listed.size !== got.bytes.length) throw fail('transfer', name);
			let bytes = got.bytes, redacted = false, cardsError = null, settingsError = null, settingsExternal = null, settingsAssetError = null;
			if (cardPart(name)) {
				try {
					const value = partCards(name, bytes);
					for (const file of Object.keys(value.notes)) if (!await allows(file)) { delete value.notes[file]; redacted = true; }
					if (redacted) bytes = te.encode(cardPartText(name, value));
				} catch (error) {
					cardsError = error.code || 'unreadable';
				}
			} else if (name === SETTINGS) {
				try {
					const parsed = await settings(bytes, {allowExternal: true});
					if (parsed.external?.length) settingsExternal = parsed.external;
				} catch (error) { settingsError = error.code || 'unreadable'; }
			}
			const id = await blob(bytes, name);
			if (settingsAsset(name)) {
				try { await verifySettingsAsset(name, id, bytes); }
				catch (error) { settingsAssetError = error.code || 'unreadable'; }
			}
			const row = {hash: id, rev: got.rev, size: got.bytes.length, ...(got.id ? {id: got.id} : {}), ...await noteFacts(name, id, bytes), ...(redacted ? {redacted: true} : {}), ...(cardsError ? {cardsError} : {}), ...(settingsError ? {settingsError} : {}), ...(settingsExternal ? {settingsExternal} : {}), ...(settingsAssetError ? {settingsAssetError} : {})}; remote.set(name, row); return row;
		}
		async function overlapped(items, sizeOf, work, gate = {held: false}) {
			let next = 0, active = 0, bytes = 0, failure = null;
			await new Promise(resolve => {
				const pump = gate.wake = () => {
					while (!failure && next < items.length && active < TRANSFERS && !gate.held) {
						const size = sizeOf(items[next]), cost = Number.isSafeInteger(size) && size >= 0 ? Math.min(size, TRANSFER_BYTES) : TRANSFER_BYTES;
						if (active && bytes + cost > TRANSFER_BYTES) break;
						const item = items[next++]; active++; bytes += cost;
						Promise.resolve().then(() => work(item)).catch(error => { failure ||= {error}; }).finally(() => { active--; bytes -= cost; pump(); });
					}
					if (!active && (failure || next >= items.length)) resolve();
				};
				pump();
			});
			if (failure) throw failure.error;
		}
		function linkSources(name) {
			const move = state.moves.find(row => row.to === name);
			return [state.base[name]?.hash, remote.get(name)?.hash, move && state.base[move.from]?.hash, move && remote.get(move.from)?.hash];
		}
		async function custody(name, id) {
			for (const target of await links(name, id, linkSources(name))) {
				const kept = state.files[target], pending = state.pending[target];
				const atomicPut = atomic() && pending?.atomic && pending.kind === 'put' && pending.hash === kept;
				const courierAsset = courier() && settingsAsset(target) && pending?.courier && pending.kind === 'put' && pending.hash === kept;
				if (!kept || state.holds[target] || !atomic() && !courierAsset && state.base[target]?.hash !== kept || remote.get(target)?.hash !== kept && !atomicPut && !courierAsset) throw fail('attachment', name);
			}
		}
		function held(name, hash) {
			if (!media(name)) return null;
			for (const [other, row] of Object.entries(state.base)) if (other !== name && row.hash === hash && media(other) && !state.pending[other] && !state.excluded[other] && remote.get(other)?.rev === row.rev) return {name: other, rev: row.rev, ...(row.id ? {id: row.id} : {})};
			return null;
		}
		async function deliver(name, observed, again = false, batched = false) {
			let op = state.pending[name];
			if (!op) return true;
			if (atomic()) { if (!op.atomic) throw fail('pending', name); return true; }
			if (courier() && op.courier && !op.attempted) return true;
			const agreed = async landed => {
				if (op.merge) await beforeSettled();
				return confirm([op.id], next => {
					if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name);
					if (unseen(next, name, op)) agreedHere(next, name, op); else next.base[name] = {...landed};
					delete next.pending[name];
				});
			};
			if (unseen(state, name, op)) {
				await change(next => { if (equal(next.pending[name], op) && !next.files[name]) delete next.pending[name]; });
				return !state.pending[name];
			}
			if (op.landed) { await agreed(op.landed); return true; }
			const [target, leaf] = at(name), seen = observed !== undefined ? observed : await get(name);
			const current = () => { if (state.excluded[name] || !equal(state.pending[name], op)) throw fail('changed', name); };
			current();
			if (op.kind === 'put') {
				if (seen?.hash !== op.hash || seen?.redacted) {
					if (op.ifAbsent ? seen : !seen || seen.rev !== op.ifRev) {
						await change(next => { if (equal(next.pending[name], op)) delete next.pending[name]; });
						throw fail('conflict', name);
					}
					if (op.attempted && !op.retry) {
						const prior = op;
						await change(next => {
							if (!equal(next.pending[name], prior)) throw fail('changed', name);
							next.outcomes[prior.id] = {name, operation: prior, receipt: {id: prior.id, reason: 'unconfirmed'}, disposition: 'kept', acknowledged: typeof store.acknowledgeOutbox !== 'function'};
							next.pending[name] = {...prior, id: crypto.randomUUID().replaceAll('-', ''), attempted: false, retry: true, after: prior.id};
						});
						op = state.pending[name];
					}
					if (op.after && !state.outcomes[op.after].acknowledged) await acknowledge();
					const bytes = await readBlob(op.hash); await guard();
					const attempted = {...op, attempted: true};
					await (batched ? batchChange : change)(next => { if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name); next.pending[name] = attempted; });
					op = attempted;
					await guard(); current();
					let receipt;
					const copy = op.ifAbsent && !op.after ? held(name, op.hash) : null;
					try { receipt = await target.put(leaf, bytes, {...(op.ifAbsent ? {ifAbsent: true} : {ifRev: op.ifRev}), ...(copy ? {copy} : {}), operationId: op.id, after: op.after}); }
					catch (error) {
						if (error?.code === 'conflict' && !again) return deliver(name, undefined, true);
						if (error?.code === 'too_large') await change(next => {
							if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name);
							next.outcomes[op.id] = {name, operation: op, receipt: {id: op.id, reason: 'too_large'}, disposition: 'kept', acknowledged: true};
							delete next.pending[name]; next.holds[name] = 'too_large'; next.last = 'waiting';
						});
						else if (['auth', 'permission', 'quota', 'rate', 'clock', 'network_scope', 'tls'].includes(error?.code)) await change(next => {
							if (!next.excluded[name] && equal(next.pending[name], op)) next.pending[name] = {...op, attempted: false};
						});
						throw error;
					}
					await guard();
					if (copy && receipt?.same === true && typeof receipt.rev === 'string' && receipt.rev) remote.set(name, {hash: op.hash, rev: receipt.rev, size: bytes.length, ...(receipt.id ? {id: receipt.id} : {})});
					const back = copy && receipt?.same === true ? remote.get(name) : await get(name);
					await guard(); current();
					if (back && !back.redacted && back.hash !== op.hash && back.rev !== receipt?.rev && typeof receipt?.rev === 'string' && receipt.rev && isNoteFile(name)) await change(next => {
						if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name);
						const landed = {hash: op.hash, rev: receipt.rev, size: bytes.length};
						if (op.merge) next.pending[name] = {...op, landed}; else { next.base[name] = landed; delete next.pending[name]; }
					});
					if (back?.redacted || back?.hash !== op.hash || back.rev !== receipt?.rev) throw fail('readback', name);
				}
				try { await agreed(remote.get(name)); }
				catch (error) {
					if (op.merge && ['changed', 'merge_stale'].includes(error?.code)) {
						await guard();
						await change(next => { if (equal(next.pending[name], op)) next.pending[name] = {...op, landed: {...remote.get(name)}}; });
						reload = true;
					}
					throw error;
				}
			} else {
				if (seen) {
					if (seen.rev !== op.ifRev || seen.hash !== op.hash) {
						if (seen.rev !== op.ifRev && isNoteFile(name) && !op.atomic && !op.courier && state.moves.some(move => move.from === name && state.files[move.to])) {
							const move = state.moves.find(move => move.from === name); let other = false;
							if (!erasing.has(op.id) && state.base[move.to]) {
								const theirs = new Set(await linesOf(seen.hash)), missing = (await linesOf(op.hash)).filter(line => !theirs.has(line));
								if (missing.length) for (const text of await earlier(move.to)) { const then = new Set(lines(text)); if (missing.some(line => !then.has(line))) { other = true; break; } }
							}
							await change(next => {
								if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name);
								next.base[name] = {...next.base[name], hash: op.hash, rev: op.ifRev}; delete next.pending[name];
								if (other) finishDirectMove(next, move, null);
							});
							return false;
						}
						const image = state;
						if (seen.rev !== op.ifRev && isNoteFile(name) && image.files[name] && !op.courier && image.base[name]?.rev === op.ifRev && image.base[name].hash === op.hash && !image.moves.some(move => move.from === name)) {
							await change(next => { if (state !== image) throw fail('changed', name); delete next.pending[name]; next.last = 'waiting'; });
							return false;
						}
						if (seen.rev === op.ifRev || !isNoteFile(name) || image.files[name] ||
							image.base[name]?.rev !== op.ifRev || image.base[name].hash !== op.hash || image.moves.some(move => move.from === name || move.to === name) ||
							typeof store.receipts === 'function' || typeof store.acknowledgeOutbox === 'function') throw fail('conflict', name);
						if (!await canRestore(name, op.hash)) {
							if (!await takeBack(name)) throw fail('conflict', name);
							await change(next => { if (state !== image) throw fail('changed', name); delete next.pending[name]; next.last = 'waiting'; });
							return false;
						}
						await readBlob(op.hash);
						await custody(name, seen.hash);
						await change(async next => {
							await guard();
							if (state !== image) throw fail('changed', name);
							next.files[name] = seen.hash;
							next.base[name] = {...seen};
							next.outcomes[op.id] = {name, operation: op, receipt: {id: op.id, reason: 'restored'}, disposition: 'kept', acknowledged: true};
							delete next.pending[name];
						});
						return true;
					}
					await readBlob(op.hash);
					await guard(); current();
					let removed;
					try { removed = await target.remove(leaf, {ifRev: op.ifRev, operationId: op.id, after: op.after}); }
					catch (error) { if (error?.code === 'conflict' && !again) return deliver(name, undefined, true); throw error; }
					await guard(); current();
					if (removed !== true && await get(name)) throw fail('readback', name);
					remote.delete(name);
					await guard(); current();
				}
				await (batched ? batchChange : change)(next => { if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name); delete next.pending[name]; delete next.base[name]; });
			}
			return true;
		}
		let uploadTotal = 0, uploadBytes = 0, uploadDone = 0;
		async function publish(name, id, was, merge) {
			providerPath(name);
			const waited = !!state.pending[name];
			if (waited) await deliver(name);
			if (store.caseInsensitive && was?.id && !was.redacted && state.files[name] === id && typeof store.enqueueBatch === 'function' && !atomic()) return agree(name, was);
			const prior = Object.values(state.outcomes).findLast(row => row.name === name && row.operation.hash === id && row.receipt.reason === 'unconfirmed' && row.operation.ifAbsent && !was);
			const dependencies = [];
			if (atomic() || courier()) for (const target of [...new Set(await links(name, id, linkSources(name)))].sort()) { const [area, leaf] = placed(target); dependencies.push({area, name: leaf, sha256: state.files[target], size: (await readBlob(state.files[target])).length}); }
			const directBatched = !waited && !prior && !merge && !atomic() && !courier() && (!was || !was.redacted);
			await (directBatched ? batchChange : change)(next => {
				if (merge && (next.excluded[name] || next.files[name] !== merge.from)) throw fail('changed', name);
				if (directBatched && (next.excluded[name] || next.pending[name])) throw fail('changed', name);
				next.pending[name] = {id: crypto.randomUUID().replaceAll('-', ''), kind: 'put', hash: id, ...(was ? {ifRev: was.rev} : {ifAbsent: true}), ...(merge ? {merge} : {}), ...(atomic() ? {atomic: true, dependencies} : courier() ? {courier: true, dependencies} : {}), ...(prior ? {retry: true, after: prior.operation.id} : {})};
			});
			const delivered = await deliver(name, waited || prior || store.caseInsensitive ? undefined : was || null, false, directBatched);
			if (activeProgress && !cardPart(name) && name !== SETTINGS && !settingsAsset(name)) {
				uploadDone++;
				const total = Math.max(uploadTotal, uploadDone);
				try { activeProgress({done: uploadDone, total, bytes: uploadBytes, fraction: total ? uploadDone / total : 1, name}); } catch {}
			}
			return delivered;
		}
		const erasing = new Set();
		async function erase(name, was, batched = false) {
			providerPath(name); const id = crypto.randomUUID().replaceAll('-', ''); erasing.add(id);
			const waited = !!state.pending[name];
			const useBatch = batched && !waited && !atomic() && !courier();
			await (useBatch ? batchChange : change)(next => {
				if (useBatch && (next.excluded[name] || next.pending[name])) throw fail('changed', name);
				next.pending[name] = {id, kind: 'remove', hash: was.hash, ifRev: was.rev, ...(atomic() ? {atomic: true, dependencies: []} : courier() ? {courier: true, dependencies: []} : {})};
			});
			return deliver(name, waited || store.caseInsensitive ? undefined : was, false, useBatch);
		}
		async function adopt(name, id, expected, agreed, conflicts) {
			await change(next => {
				if (next.files[name] !== expected) throw fail('changed', name);
				next.files[name] = id;
				if (agreed) next.base[name] = {...agreed};
				if (conflicts) next.merges[name] = {hash: id, conflicts};
			});
		}
		const ownConflictCopy = (name, other) => {
			const slash = other.lastIndexOf('/'), prefix = slash < 0 ? '' : other.slice(0, slash + 1);
			if (!name.startsWith(prefix)) return false;
			const dot = other.lastIndexOf('.'), split = dot > slash ? dot : other.length;
			const stem = other.slice(slash + 1, split), ext = other.slice(split);
			const m = /^(.*) \(conflict (\d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?)\)$/.exec(ext ? (name.endsWith(ext) ? name.slice(prefix.length, -ext.length) : '') : name.slice(prefix.length));
			if (!m) return false;
			return m[1] === stem || fitConflictPath('', stem, ' (conflict ' + m[2] + ')', ext) === name.slice(prefix.length);
		};
		async function adoptCodeAlias(name, there) {
			const origins = next => [...new Set([...Object.keys(next.files), ...Object.keys(next.base)])].filter(other =>
				other !== name && codeFile(other) && (next.files[other] === there.hash || next.base[other]?.hash === there.hash) &&
				(remote.get(other)?.hash !== there.hash || ownConflictCopy(name, other)));
			const matches = origins(state);
			if (!matches.length) return false;
			const holdPair = async () => {
				await change(next => { for (const file of [name, ...matches]) next.holds[file] ||= 'conflict'; next.last = 'waiting'; });
				return true;
			};
			if (matches.length !== 1) return holdPair();
			const original = matches[0], before = state.base[original];
			const unchanged = next => before?.hash === there.hash && next.files[original] === there.hash && equal(next.base[original], before) &&
				!next.files[name] && !next.base[name] && !next.pending[name] && !next.pending[original] &&
				!next.excluded[name] && !next.excluded[original] && !next.holds[name] && !next.holds[original] &&
				!next.moves.some(move => [move.from, move.to].some(file => file === name || file === original)) &&
				origins(next).length === 1;
			const aliases = [...remote].filter(([other, row]) => other !== original && codeFile(other) && row.hash === there.hash);
			if (!unchanged(state) || aliases.length !== 1 || aliases[0][0] !== name) return holdPair();
			const alias = await get(name), source = await get(original);
			if (!alias || alias.hash !== there.hash || !source || source.hash === there.hash || !unchanged(state)) return holdPair();
			await change(next => {
				if (!unchanged(next) || Object.entries(next.files).some(([other, id]) => other !== original && other !== name && id === source.hash)) throw fail('changed', original);
				next.files[name] = alias.hash; next.base[name] = {...alias};
				next.files[original] = source.hash; next.base[original] = {...source};
			});
			return true;
		}
		const written = new Set(Object.entries(state.copies).filter(([key, made]) => { const id = key.slice(-64), here = state.files[made]; return here && here !== id && (state.base[made]?.hash || id) === id; }).map(([key]) => key));
		function copyTarget(name, id) {
			const key = name + ':' + id;
			let target = state.copies[key]; const free = path => !(state.files[path] && state.files[path] !== id || remote.has(path) && remote.get(path).hash !== id);
			if (!target || !free(target)) {
				const slash = name.lastIndexOf('/'), prefix = slash < 0 ? '' : name.slice(0, slash + 1);
				const dot = name.lastIndexOf('.'), split = dot > slash ? dot : name.length;
				const stem = name.slice(slash + 1, split), ext = name.slice(split), day = conflictDay(now());
				target = fitConflictPath(prefix, stem, ' (conflict ' + day + ')', ext);
				for (let n = 1; !free(target); n++) target = fitConflictPath(prefix, stem, ' (conflict ' + day + ' ' + id.slice(0, 12) + (n > 1 ? ' ' + n : '') + ')', ext);
			}
			return target;
		}
		async function copy(name, id, {publish: send = true, relocate = null} = {}) {
			const key = name + ':' + id, made = state.copies[key];
			if (written.has(key) && state.files[made]) { if (relocate) await change(next => relocate(next, made)); return made; }
			const target = copyTarget(name, id);
			await change(async next => {
				if (next.files[target] && next.files[target] !== id) throw fail('taken', target);
				next.copies[key] = target; next.files[target] = id; await relocate?.(next, target);
			});
			if (!send) return target;
			const seen = await get(target);
			if (seen && seen.hash !== id) throw fail('taken', target);
			if (!seen) await publish(target, id, null); else await agree(target, seen);
			return target;
		}
		async function keepBeside(name, local, taken) {
			await copy(name, local, {relocate: next => {
				if (next.files[name] !== local) throw fail('changed', name);
				next.files[name] = taken.hash; next.base[name] = {...taken};
			}});
		}
		function knownSettingsAssetIds() {
			const ids = new Map();
			for (const [name, id] of Object.entries(state.files)) if (settingsAsset(name)) ids.set(name, id);
			for (const [name, row] of Object.entries(state.base)) if (settingsAsset(name) && !ids.has(name)) ids.set(name, row.hash);
			for (const [name, row] of remote) if (settingsAsset(name) && !row.settingsAssetError && !ids.has(name)) ids.set(name, row.hash);
			return ids;
		}
		async function resolveSettings(manifestBytes) {
			const probe = await settings(manifestBytes, {allowExternal: true});
			if (!probe.external?.length) return probe;
			const ids = knownSettingsAssetIds(), externalBlobs = new Map();
			for (const sha of probe.external) {
				const assetName = SETTINGS_AREA + '/' + sha;
				const id = ids.get(assetName);
				if (!id || state.holds[assetName] || remote.get(assetName)?.settingsAssetError) throw fail('attachment', SETTINGS);
				externalBlobs.set(sha, await readBlob(id));
			}
			return settings(manifestBytes, {externalBlobs});
		}
		async function mergeSettingsLocal(localBytes, remoteBytes) {
			const a = await resolveSettings(localBytes), b = await resolveSettings(remoteBytes);
			const packed = await encodePersonalSettingsWithAssets({
				records: mergePersonal(a.records, b.records),
				blobs: {...a.blobs, ...b.blobs},
				extra: {...b.extra, ...a.extra},
			}, {inlineCap: settingsInlineCap});
			return {
				hash: await blob(packed.bytes, SETTINGS),
				settingsAssets: Object.entries(packed.assets).map(([sha, bytes]) => ({name: SETTINGS_AREA + '/' + sha, sha, bytes})),
			};
		}
		async function stageAndPublishSettingsAssets(list) {
			ensureSettingsArea();
			for (const {name: assetName, sha, bytes: assetBytes} of list) {
				const assetId = await blob(assetBytes, assetName);
				await verifySettingsAsset(assetName, assetId, assetBytes);
				if (state.files[assetName] !== assetId) {
					await change(next => {
						if (next.excluded[assetName]) throw fail('locked', assetName);
						next.files[assetName] = assetId;
						mark(next, assetName);
					});
				}
				if (state.base[assetName]?.hash === assetId && remote.get(assetName)?.hash === assetId) continue;
				const seen = remote.has(assetName) ? remote.get(assetName) : await get(assetName);
				if (seen?.settingsAssetError) throw fail(seen.settingsAssetError, assetName);
				if (seen && seen.hash !== assetId) throw fail('unreadable', assetName);
				if (!seen) await publish(assetName, assetId, null);
				else await agree(assetName, seen);
			}
		}
		async function merged(name, local, there, before) {
			if (/\.md$/i.test(name)) {
				await scanNote(name, local);
				await scanNote(name, there.hash);
				if (before && before.hash !== local && before.hash !== there.hash) await scanNote(name, before.hash);
			}
			if (local === there.hash) return {hash: local};
			await readBlob(local);
			if (before && before.hash !== local) await readBlob(before.hash);
			if (before?.hash === there.hash) return {hash: local};
			if (before?.hash === local) return {hash: there.hash};
			if (media(name)) {
				await copy(name, there.hash); await copy(name, local);
				throw fail('conflict', name);
			}
			if (name === SETTINGS) return mergeSettingsLocal(await readBlob(local), await readBlob(there.hash));
			if (!/\.md$/i.test(name)) { await copy(name, there.hash); return {hash: local}; }
			if (await signedAny(before?.hash, local, there.hash)) {
				if (await signed(local) && !await signed(there.hash)) { await copy(name, there.hash); return {hash: local}; }
				await copy(name, local); return {hash: there.hash};
			}
			let peerDevice = '';
			const home = remote.get(cardHome(name)), about = remote.get(CARDS_ABOUT);
			if (home?.hash || about?.hash) {
				try {
					const parsed = {notes: home?.hash ? partCards(cardHome(name), await readBlob(home.hash)).notes : {}, devices: about?.hash ? partCards(CARDS_ABOUT, await readBlob(about.hash)).devices : null}, ownId = label || state.device;
					const by = parsed.notes?.[name]?.by;
					if (by && by !== ownId && by !== 'files') peerDevice = by;
					else if (parsed.devices) {
						const peers = Object.keys(parsed.devices).filter(id => id !== ownId && id !== 'files');
						if (peers.length === 1) peerDevice = peers[0];
					}
				} catch {}
			}
			return mergeNote(name, before?.hash, local, there.hash, label || state.device, peerDevice);
		}
		async function separateNewMedia(name, local, there) {
			const sharedLink = async (note, id, base) => remote.get(note)?.hash === id && (!base || (await links(note, base.hash)).includes(name));
			for (const [note, id] of Object.entries(state.files)) if (await sharedLink(note, id, state.base[note]) && (await links(note, id)).includes(name)) return false;
			const seen = await get(name);
			if (seen?.hash !== there.hash || seen.rev !== there.rev) throw fail('changed', name);
			await copy(name, local, {relocate: async (next, target) => {
				await guard();
				if (next.files[name] !== local || next.base[name]) throw fail('changed', name);
				const has = path => Boolean(next.files[path] || next.base[path]);
				for (const [note, id] of Object.entries(next.files)) if (/\.md$/i.test(note)) {
					const stored = await readBlob(id);
					let text; try { text = canonicalNote(td.decode(stored)); } catch { continue; }
					if (unsupportedNoteFormat(text)) continue;
					if (filesOf(text, note, {has}).some(row => row.path === name) && await sharedLink(note, id, next.base[note])) throw fail('conflict', name);
					const rewritten = relinkFiles(text, note, new Map([[name, target]]), note, has);
					if (rewritten !== text) { next.files[note] = await blob(te.encode(rewritten)); delete next.merges[note]; mark(next, note); }
				}
				await guard(); next.files[name] = there.hash; next.base[name] = {...there};
			}});
			return true;
		}
		async function attempt(name, work) {
			try { await work(); } catch (error) {
				if (['crash', 'cancelled'].includes(error?.code) || reload) throw error;
				const file = error.file || name;
				if (nestedNote(file) && ['unreadable', 'attachment', 'case'].includes(error?.code) && await foreign(file)) return;
				await hold(file, error.code || 'transfer');
			}
		}
		async function foreign(name) {
			if (state.files[name] || state.base[name] || state.pending[name]) return false;
			const part = remote.get(cardHome(name));
			try { return !(part?.hash && !part.cardsError && partCards(cardHome(name), await readBlob(part.hash)).notes[name]); } catch { return false; }
		}
		const pulledDeletes = new Set(), erasedNotes = new Set();
		async function sendWave(toSend, sizeOf) {
			const verified = [], tooLarge = [], resetUnsent = [], sendHolds = [], conflictFallbacks = [];
			await overlapped(toSend, ([item]) => sizeOf(item), async ([item, , op]) => {
				try {
					const [target, leaf] = at(item);
					const bytes = await readBlob(op.hash);
					await guard();
					if (state.excluded[item] || !equal(state.pending[item], op)) throw fail('changed', item);
					let receipt;
					try { receipt = await target.put(leaf, bytes, {...(op.ifAbsent ? {ifAbsent: true} : {ifRev: op.ifRev}), operationId: op.id}); }
					catch (error) {
						if (error?.code === 'conflict') { conflictFallbacks.push(item); return; }
						if (error?.code === 'too_large') { tooLarge.push([item, op]); return; }
						if (['auth', 'permission', 'quota', 'rate', 'clock', 'network_scope', 'tls'].includes(error?.code)) resetUnsent.push([item, op, error.code]);
						throw error;
					}
					await guard();
					const back = await get(item);
					await guard();
					if (state.excluded[item] || !equal(state.pending[item], op)) throw fail('changed', item);
					if (back?.redacted || back?.hash !== op.hash || back.rev !== receipt?.rev) throw fail('readback', item);
					verified.push([item, op, {...remote.get(item)}]);
					if (activeProgress && !cardPart(item) && item !== SETTINGS && !settingsAsset(item)) {
						uploadDone++;
						const total = Math.max(uploadTotal, uploadDone);
						try { activeProgress({done: uploadDone, total, bytes: uploadBytes, fraction: total ? uploadDone / total : 1, name: item}); } catch {}
					}
				} catch (error) {
					if (['crash', 'cancelled'].includes(error?.code) || reload) throw error;
					sendHolds.push([error.file || item, error.code || 'transfer']);
				}
			});
			if (verified.length || tooLarge.length || resetUnsent.length || sendHolds.length) {
				await change(next => {
					for (const [item, op, agreed] of verified) {
						if (next.excluded[item] || !equal(next.pending[item], op)) throw fail('changed', item);
						next.base[item] = agreed; delete next.pending[item];
					}
					for (const [item, op] of tooLarge) {
						if (next.excluded[item] || !equal(next.pending[item], op)) throw fail('changed', item);
						next.outcomes[op.id] = {name: item, operation: op, receipt: {id: op.id, reason: 'too_large'}, disposition: 'kept', acknowledged: true};
						delete next.pending[item]; next.holds[item] = 'too_large'; next.last = 'waiting';
					}
					for (const [item, op] of resetUnsent) {
						if (!next.excluded[item] && equal(next.pending[item], op)) next.pending[item] = {...op, attempted: false};
					}
					for (const [f, r] of sendHolds) { next.holds[f] = r; next.last = 'waiting'; }
				});
			}
			for (const item of conflictFallbacks) await attempt(item, () => deliver(item, undefined, true));
			return conflictFallbacks.length > 0;
		}
		async function settleCards() {
			const names = () => [...new Set([...Object.keys(state.files), ...Object.keys(state.base), ...Object.keys(state.pending), ...remote.keys()])].filter(cardPart).sort();
			if (state.excluded[CARDS] || state.holds[CARDS]) return;
			await attempt(CARDS, async () => {
				for (const name of names()) if (state.pending[name]) {
					if (state.pending[name].kind === 'put') await custody(name, state.pending[name].hash);
					await deliver(name);
				}
				if (incomplete.has(CARDS_AREA)) return;
				const broken = names().map(name => remote.get(name)?.cardsError).find(Boolean);
				if (broken) throw fail(broken, CARDS);
				const local = state.files[CARDS], here = local ? cards(await readBlob(local)) : null, untouched = here && {...here, notes: {...here.notes}};
				const claimed = document => { for (const {to} of state.moves) if (!state.base[to] && remote.has(to) && !state.pending[to]?.attempted && document?.notes[to]?.was) { document.notes[to] = {...document.notes[to]}; delete document.notes[to].was; } return document; };
				claimed(here);
				const part = async (name, id) => id ? partCards(name, await readBlob(id)) : null;
				for (const name of names()) {
					const there = remote.get(name), mine = state.files[name], agreed = state.base[name];
					if (!there || !mine || !agreed || there.hash === mine || !there.redacted && !Object.keys(state.excluded).some(file => cardHome(file) === name)) continue;
					const theirs = (await part(name, there.hash)).notes, ours = (await part(name, mine)).notes, before = (await part(name, agreed.hash)).notes;
					const missing = Object.entries(ours).filter(([file, row]) => state.files[file] && !Object.hasOwn(theirs, file) && equal(row, before[file]));
					if (missing.length) remote.set(name, {...there, hash: await blob(te.encode(cardPartText(name, {notes: {...theirs, ...Object.fromEntries(missing)}})))});
				}
				const changed = names().filter(name => remote.has(name) && remote.get(name).hash !== state.files[name] && remote.get(name).hash !== state.base[name]?.hash);
				let next = here;
				const drop = document => { for (const file of [...pulledDeletes, ...erasedNotes]) if (!state.files[file] && Object.hasOwn(document.notes, file)) delete document.notes[file]; };
				if (changed.length || !here && names().some(name => remote.has(name))) {
					const taking = new Set(here ? changed : names().filter(name => remote.has(name)));
					const merging = [...taking].filter(name => state.files[name] && state.files[name] !== state.base[name]?.hash);
					for (const move of here ? state.moves : []) { const pair = [cardHome(move.from), cardHome(move.to)]; if (pair.some(name => taking.has(name))) for (const name of pair) { taking.add(name); if (!merging.includes(name)) merging.push(name); } }
					next = here ? {...here, notes: {...here.notes}} : {version: 1, notes: {}, sections: {at: 0, list: []}};
					const replace = (name, document) => {
						if (name === CARDS_ABOUT) { const {version, notes: _notes, ...about} = document; next = {version, notes: next.notes, ...about}; return; }
						for (const file of Object.keys(next.notes)) if (cardHome(file) === name) delete next.notes[file];
						Object.assign(next.notes, document.notes);
					};
					for (const name of taking) if (!merging.includes(name)) replace(name, await part(name, remote.get(name)?.hash) || {notes: {}});
					if (merging.length) {
						const side = async id => {
							const out = {version: 1, notes: {}, sections: {at: 0, list: []}};
							for (const name of merging) {
								const document = await part(name, id(name));
								if (name === CARDS_ABOUT) { if (document) { const {notes: _notes, ...about} = document; Object.assign(out, about); } else out.sections = null; }
								else Object.assign(out.notes, document?.notes);
							}
							return out;
						};
						const before = await side(name => state.base[name]?.hash), mine = claimed(await side(name => state.files[name])), theirs = await side(name => remote.get(name)?.hash);
						mine.sections ||= {at: 0, list: []}; theirs.sections ||= {at: 0, list: []};
						const settled = mergeCards(before, mine, theirs, state.moves);
						for (const name of merging) replace(name, name === CARDS_ABOUT ? settled : {notes: Object.fromEntries(Object.entries(settled.notes).filter(([file]) => cardHome(file) === name))});
					}
					next.notes = Object.fromEntries(Object.entries(next.notes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
				} else if (next && (pulledDeletes.size || erasedNotes.size)) next = {...next, notes: {...next.notes}};
				if (!next) return;
				drop(next);
				const id = equal(next, untouched) ? local : await blob(te.encode(JSON.stringify(next)));
				if (id !== local) { await custody(CARDS, id); await adopt(CARDS, id, local, null); }
				const bare = names().filter(name => remote.get(name)?.redacted && !state.files[name] && !state.pending[name]);
				if (bare.length) await change(async next => { for (const name of bare) next.files[name] = await blob(te.encode(cardPartText(name, {notes: {}}))); });
				const same = names().filter(name => remote.has(name) && remote.get(name).hash === state.files[name] && (!remote.get(name).redacted || state.base[name]));
				if (state.cardsRemote || same.some(name => !equal(state.base[name], remote.get(name)))) await change(next => {
					for (const name of same) if (next.files[name] === remote.get(name).hash) next.base[name] = {...remote.get(name)};
					delete next.cardsRemote;
				});
				const send = names().filter(name => state.files[name] && !state.pending[name] && !same.includes(name));
				const leaving = new Set();
				for (const name of send) if (name !== CARDS_ABOUT && remote.has(name)) { const mine = (await part(name, state.files[name])).notes; if (Object.keys((await part(name, remote.get(name).hash)).notes).some(file => !Object.hasOwn(mine, file))) leaving.add(name); }
				for (const wave of [send.filter(name => !leaving.has(name)), send.filter(name => leaving.has(name))]) {
					if (wave.length && Object.keys(state.holds).some(cardPart)) return;
					const unproved = name => Object.values(state.outcomes).some(row => row.name === name && row.receipt.reason === 'unconfirmed');
					const alone = atomic() || courier() ? wave : wave.filter(name => unproved(name) || remote.get(name)?.redacted), together = wave.filter(name => !alone.includes(name));
					await overlapped(alone, () => 0, name => attempt(name, async () => { await custody(name, state.files[name]); await publish(name, state.files[name], remote.get(name) || null); }));
					if (!together.length) continue;
					const ops = [];
					for (const name of together) {
						providerPath(name); await custody(name, state.files[name]);
						const there = remote.get(name);
						ops.push([name, state.files[name], {id: crypto.randomUUID().replaceAll('-', ''), kind: 'put', hash: state.files[name], ...(there ? {ifRev: there.rev} : {ifAbsent: true}), attempted: true}]);
					}
					await guard();
					await change(next => { for (const [name, local, op] of ops) { if (next.excluded[name] || next.pending[name] || next.files[name] !== local) throw fail('changed', name); next.pending[name] = op; } });
					await sendWave(ops, () => 0);
				}
			});
		}
		await guard(); await store.beginPoll?.();
		await guard();
		try {
			if (typeof store.area === 'function') for (const area of ['files', CARDS_AREA]) {
				const opened = area === CARDS_AREA && (state.excluded[CARDS] || !await allows(CARDS)) ? null : store.area(area);
				if (opened) areas.set(area, opened);
			}
			if ([...Object.keys(state.files), ...Object.keys(state.base), ...Object.keys(state.pending)].some(settingsAsset)) ensureSettingsArea();
			await reconcileCreated({store, state: () => state, change, guard, at, readBlob, blob, noteFacts, ready, device: label || state.device});
			const listArea = async (area, target) => {
				await guard();
				const listing = await target.list();
				await guard();
				if (!Array.isArray(listing)) throw fail('listing');
				for (const row of listing) {
					if (!row || typeof row.name !== 'string') throw fail('listing');
					const name = fullName(area, row.name);
					if (ignoredPath(name) || plainOwnProbe(name) || name === CARDS || outsideSidecar(area, row.name) || area === CARDS_AREA && !cardPart(name)) continue;
					if (area === 'files' && !media(name) && !nestedNote(name) && !inFixedFolder(name)) continue;
					try { if (area === 'files') providerPath(row.name); else plainName(row.name, {area}); }
					catch (error) { if (area === 'files' && !inFixedFolder(name)) continue; refused.set(name, error.code || 'name'); incomplete.add(area); continue; }
					if (state.excluded[name]) continue;
					try { path(name); } catch { continue; }
					if (census.has(name)) throw fail('listing', name);
					census.set(name, row);
				}
			};
			await Promise.all([...areas].map(([area, target]) => listArea(area, target)));
			if (refused.size) await change(next => { next.holds = {...next.holds, ...Object.fromEntries(refused)}; next.last = 'waiting'; });
			const stagedPull = [];
			let stageLimit = TRANSFERS, stagedPullBytes = 0;
			const knownBaseHashes = new Set(Object.values(state.base).map(r => r.hash));
			const flushStagedPull = async () => {
				if (!stagedPull.length) return;
				const batch = stagedPull.splice(0);
				stagedPullBytes = 0;
				stageLimit = Math.min(256, stageLimit < 12 ? 12 : stageLimit < 32 ? 32 : stageLimit * 3);
				await change(async next => {
					const reserved = new Set(next.moves.flatMap(row => [row.from, row.to]));
					for (const [name, row] of batch) {
						if (next.files[name] || next.base[name] || next.pending[name] || next.excluded[name] || next.holds[name] || reserved.has(name)) continue;
						if (/\.md$/i.test(name) && (!row.note || row.note.error || row.note.links.some(target =>
							!next.files[target] || next.base[target]?.hash !== next.files[target] || next.holds[target] || next.excluded[target] || remote.get(target)?.hash !== next.files[target]))) continue;
						next.files[name] = row.hash; next.base[name] = {...row}; knownBaseHashes.add(row.hash);
					}
					await guard();
				});
			};
			const FOLD_MULTI = Symbol('fold-multi');
			const buildFoldedIndex = (pools, skip = null) => {
				const map = new Map();
				for (const pool of pools) for (const k of pool) {
					if (skip?.has(k)) continue;
					const f = fold(k), prev = map.get(f);
					if (prev === undefined) map.set(f, k);
					else if (prev !== k) map.set(f, FOLD_MULTI);
				}
				return map;
			};
			const hasFoldedIn = (map, target) => { const hit = map.get(fold(target)); return hit !== undefined && hit !== target; };
			const checkpoints = !atomic() || !state.head;
			const pullEntries = async entries => {
				let flushing = Promise.resolve();
				const gate = {held: false};
				let pullFolded = buildFoldedIndex([census.keys(), Object.keys(state.files), Object.keys(state.base), Object.keys(state.pending)]);
				await overlapped(entries, ([, row]) => row.size, async ([name, row]) => {
					const known = state.base[name];
					if (known?.rev === row.rev && known.size === row.size && (!row.id || known.id === row.id) && !state.pending[name]) { remote.set(name, known); return; }
					const got = await get(name);
					if (got === null) { census.delete(name); pullFolded = null; return; }
					if (typeof reportDownload === "function") reportDownload(name);
					pullFolded ||= buildFoldedIndex([census.keys(), Object.keys(state.files), Object.keys(state.base), Object.keys(state.pending)]);
					const canStage = checkpoints && !got.redacted && !state.files[name] && !state.base[name] && !state.pending[name] && !state.excluded[name] && !state.holds[name] &&
						!hasFoldedIn(pullFolded, name) &&
						(media(name) || settingsAsset(name) && !got.settingsAssetError || /\.md$/i.test(name) && got.note && !got.note.error && !knownBaseHashes.has(got.hash));
					if (canStage) {
						stagedPull.push([name, got]);
						stagedPullBytes += row.size || 0;
						if (stagedPull.length >= stageLimit || stagedPullBytes >= 4 * 1024 * 1024) {
							gate.held = true;
							try { await (flushing = flushing.then(flushStagedPull)); } finally { gate.held = false; gate.wake?.(); }
						}
					}
				}, gate).catch(async error => { await flushing.catch(() => {}); await flushStagedPull().catch(() => {}); throw error; });
				await flushing;
			};
			const pulls = [...census].sort(([a], [b]) => Number(subArea(a)) - Number(subArea(b)) || Number(cardPart(a)) - Number(cardPart(b)) || a.localeCompare(b));
			let downloadTotal = 0, downloadBytes = 0, downloadDone = 0;
			if (activeProgress) {
				for (const [name, row] of pulls) {
					if (cardPart(name) || name === SETTINGS || settingsAsset(name) || ignoredPath(name)) continue;
					const known = state.base[name];
					if (known?.rev === row.rev && known.size === row.size && (!row.id || known.id === row.id) && !state.pending[name]) continue;
					downloadTotal++;
					if (Number.isFinite(row.size) && row.size > 0) downloadBytes += row.size;
				}
			}
			const reportDownload = name => {
				if (!activeProgress || !downloadTotal || cardPart(name) || name === SETTINGS || settingsAsset(name) || ignoredPath(name)) return;
				downloadDone++;
				const total = Math.max(downloadTotal, downloadDone);
				try { activeProgress({phase: 'download', done: downloadDone, total, bytes: downloadBytes, fraction: total ? downloadDone / total : 1, name}); } catch {}
			};
			await pullEntries(pulls.filter(([name]) => !media(name)));
			const wanted = new Set();
			for (const [name, id] of [...remote].map(([name, row]) => [name, row.hash]).concat(Object.entries(state.files))) if (/\.md$/i.test(name)) for (const file of (await noteFacts(name, id)).note?.links || []) wanted.add(file);
			const folders = new Set();
			for (const [name, id] of [...[...remote].filter(([name]) => cardPart(name)).map(([name, row]) => [name, row.hash]), [CARDS, state.files[CARDS]]]) if (id) try { const body = await readBlob(id); for (const row of Object.values((name === CARDS ? cards(body) : partCards(name, body)).notes)) if (row?.files) folders.add(row.files); } catch {   }
			for (const name of [...census.keys()]) if (media(name) && !travels(name, wanted, folders) && !state.base[name] && !state.files[name] && !state.pending[name]) census.delete(name);
			await pullEntries(pulls.filter(([name]) => media(name) && census.has(name)));
			if (!areas.has(SETTINGS_AREA) && remote.get(SETTINGS)?.settingsExternal?.length && typeof store.area === 'function') {
				ensureSettingsArea();
				const beforeRefused = refused.size;
				await listArea(SETTINGS_AREA, areas.get(SETTINGS_AREA));
				if (refused.size > beforeRefused) await change(next => { next.holds = {...next.holds, ...Object.fromEntries(refused)}; next.last = 'waiting'; });
				const extraPulls = [...census].filter(([name]) => settingsAsset(name)).sort(([a], [b]) => a.localeCompare(b));
				if (extraPulls.length) await pullEntries(extraPulls);
			}
			if (atomic()) await change(next => {
				if (!next.batch) for (const [name, row] of Object.entries(next.pending)) if (row.atomic && !pendingCurrent(next, {name, operation: row})) delete next.pending[name];
				if (!Object.keys(next.pending).length) { const head = store.observedHead; if (!headRevision(head)) throw fail('head'); next.head = {place, observed: head, current: head}; }
				else if (!next.head || next.head.place !== place) throw fail('head');
			});
			for (const name of Object.keys(state.pending).filter(name => !ignoredPath(name) && (subArea(name) || state.pending[name].kind === 'remove' || state.pending[name].landed))) await attempt(name, async () => {
				if (media(name) && state.pending[name].kind === 'remove') for (const [note, row] of remote) if (isNoteFile(note) && state.files[note] !== row.hash && state.base[note]?.hash !== row.hash && (await scanNote(note, row.hash)).links.includes(name)) throw fail('attachment', name);
				if (settingsAsset(name) && state.pending[name].kind === 'remove') {
					const sha = name.slice(SETTINGS_AREA.length + 1), remoteSettings = remote.get(SETTINGS);
					if (remoteSettings && (state.files[SETTINGS] !== remoteSettings.hash && state.base[SETTINGS]?.hash !== remoteSettings.hash) && (remoteSettings.settingsExternal || []).includes(sha)) throw fail('attachment', name);
				}
				await deliver(name);
			});
			await reconcileCaseNames({store, state: () => state, change, guard, get, at, remote, refused, incomplete, moveCards, readBlob, failed: () => reload});
			const moved = new Set(state.moves.flatMap(row => [row.from, row.to])), reborn = new Set();
			const caseIndex = {seq: null, remoteAt: 0, count: new Map(), byFold: new Map()};
			const caseAdd = key => {
				const c = caseIndex.count.get(key) || 0; caseIndex.count.set(key, c + 1);
				if (!c) { const f = fold(key); let group = caseIndex.byFold.get(f); if (!group) caseIndex.byFold.set(f, group = new Set()); group.add(key); }
			};
			const caseRemove = key => {
				const c = caseIndex.count.get(key) || 0;
				if (c > 1) { caseIndex.count.set(key, c - 1); return; }
				caseIndex.count.delete(key);
				const f = fold(key), group = caseIndex.byFold.get(f);
				if (group) { group.delete(key); if (!group.size) caseIndex.byFold.delete(f); }
			};
			const caseRebuild = seq => {
				caseIndex.count.clear(); caseIndex.byFold.clear();
				for (const k of remote.keys()) caseAdd(k);
				for (const k of Object.keys(state.files)) caseAdd(k);
				for (const k of Object.keys(state.pending)) caseAdd(k);
				caseIndex.seq = seq ?? null; caseIndex.remoteAt = remote.log.length;
			};
			const caseFolded = f => {
				const seq = stateSeq.get(state);
				if (seq === undefined || caseIndex.seq === null || caseIndex.seq < stateDeltas.base || caseIndex.seq > seq) caseRebuild(seq);
				else {
					for (; caseIndex.remoteAt < remote.log.length; caseIndex.remoteAt++) { const [op, k] = remote.log[caseIndex.remoteAt]; if (op > 0) caseAdd(k); else caseRemove(k); }
					for (let i = caseIndex.seq; i < seq; i++) {
						const row = stateDeltas.rows[i - stateDeltas.base];
						for (const k of row.fileRemoves) caseRemove(k);
						for (const k of row.pendingRemoves) caseRemove(k);
						for (const k of row.fileAdds) caseAdd(k);
						for (const k of row.pendingAdds) caseAdd(k);
					}
					caseIndex.seq = seq;
				}
				return caseIndex.byFold.get(f) || [];
			};
			const cardThere = async note => {
				const part = remote.get(cardHome(note));
				if (!part?.hash) return null;
				try { return partCards(cardHome(note), await readBlob(part.hash)).notes[note] || null; }
				catch (error) { if (['newer', 'unreadable'].includes(error?.code)) return null; throw error; }
			};
			const saidWas = async note => (await cardThere(note))?.was || null;
			const knownBefore = new Set(Object.keys(state.base));
			async function anotherNote({from, to}, source, old) {
				if (!old || source.hash === old.hash) return false;
				const theirMarks = cleanMarks((await cardThere(from))?.marks), ours = state.files[CARDS] ? cleanMarks(cards(await readBlob(state.files[CARDS])).notes[to]?.marks) : [];
				if (theirMarks.length && ours.length && !theirMarks.some(mark => ours.includes(mark))) return true;
				for (const [other, row] of remote) if (other !== from && other !== to && isNoteFile(other)) {
					if (!knownBefore.has(other) && sameWords(row, old)) return true;
					const line = await saidWas(other);
					if (line?.file === from && line.hash === old.hash) return true;
				}
				const lines = await linesOf(old.hash), theirs = await linesOf(source.hash), shared = lines.filter(line => theirs.includes(line));
				if (!lines.length || !shared.length) return lines.length > 0;
				if (shared.length > 1 || shared[0] !== lines[0] || !/^#\s/.test(lines[0]) || lines.length === 1) return false;
				const line = remote.has(to) && await saidWas(to), words = rows => rows.slice(1).join(' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [], before = new Set(words(lines));
				return line?.file === from && line.hash === old.hash && line.at !== state.moves.find(row => row.from === from)?.at || !words(theirs).some(word => before.has(word));
			}
			async function shares(one, other) { const lines = new Set(await linesOf(other)); return (await linesOf(one)).some(line => lines.has(line)); }
			const join = (to, id, expected, at, row, conflicts) => change(next => {
				if (next.files[to] !== expected) throw fail('changed', to);
				next.files[to] = id; next.base[at] = {...row};
				const sent = next.pending[to]; if (at === to && sent && !sent.atomic && !sent.courier) delete next.pending[to];
				if (conflicts) next.merges[to] = {hash: id, conflicts};
			});
			async function stepAside(move, local) {
				const names = new Set([...Object.keys(state.files), ...Object.keys(state.base), ...remote.keys()].map(noteNameKey)), split = move.to.lastIndexOf('.');
				let n = 2, free; do free = move.to.slice(0, split) + ' ' + n++ + move.to.slice(split); while (names.has(noteNameKey(free)));
				providerPath(free);
				const part = remote.get(cardHome(move.to)), theirs = part?.hash && !part.cardsError ? partCards(cardHome(move.to), await readBlob(part.hash)).notes[move.to] : null;
				await change(async next => {
					const row = next.moves.find(row => row.from === move.from && row.to === move.to);
					if (!row || next.files[move.to] !== local || next.files[free]) throw fail('changed', move.to);
					next.files[free] = local; delete next.files[move.to]; delete next.holds[move.to];
					if (next.merges[move.to]) { next.merges[free] = next.merges[move.to]; delete next.merges[move.to]; }
					await moveCards(next, move.to, free, next.base[move.from] && {file: move.from, hash: next.base[move.from].hash, at: row.at}, true);
					if (theirs && next.files[CARDS]) {
						const value = cards(await readBlob(next.files[CARDS])), card = value.notes[free], own = cleanMarks(row.marks), rest = cleanMarks(theirs.marks).filter(mark => !own.includes(mark));
						if (card && own.length) card.marks = own;
						value.notes[move.to] = own.length && rest.length ? {...theirs, marks: rest} : theirs; next.files[CARDS] = await blob(te.encode(JSON.stringify(value)));
					}
					row.to = free; mark(next, move.to); mark(next, free); next.last = 'waiting';
				});
				return state.moves.find(row => row.from === move.from);
			}
			for (const [name, old] of Object.entries(state.base)) {
				if (incomplete.has('') || subArea(name) || ignoredPath(name) || state.holds[name] || moved.has(name) || remote.has(name)) continue;
				const back = await get(name);
				if (back) { if (back.hash !== old.hash) reborn.add(name); continue; }
				if (state.pending[name]) continue;
				const unclaimed = [...remote].filter(([other]) => !subArea(other) && other !== CARDS && !cardPart(other) && other !== SETTINGS && !foreignCopy(other) && !state.base[other] && !state.files[other] && !moved.has(other));
				if (state.files[name] !== old.hash) {
					const capitals = state.files[name] && isNoteFile(name) ? unclaimed.filter(([other]) => isNoteFile(other) && fold(other) === fold(name)) : [];
					if (capitals.length !== 1) continue;
					const [[other, row]] = capitals, line = await saidWas(other), said = line?.file === name && line.hash === old.hash ? line : null;
					if (!said && !sameWords(row, old)) continue;
					const local = state.files[name];
					await change(async next => { if (next.files[name] !== local || next.files[other] || next.pending[name]) throw fail('changed', name); await moveCards(next, name, other, said, true); next.files[other] = local; next.base[other] = {...old}; delete next.files[name]; delete next.base[name]; if (next.merges[name]) { next.merges[other] = next.merges[name]; delete next.merges[name]; } });
					continue;
				}
				let matches = unclaimed.filter(([, row]) => sameWords(row, old)), said;
				if (!matches.length && isNoteFile(name)) for (const [other, row] of unclaimed) {
					const line = isNoteFile(other) && await saidWas(other);
					if (line?.file === name && line.hash === old.hash) { matches = [[other, row]]; said = line; break; }
				}
				if (matches.length > 1) { await hold(name, 'rename'); continue; }
				if (matches.length === 1) {
					const otherSource = !said && Object.entries(state.base).some(([other, row]) => other !== name && !subArea(other) && !moved.has(other) && !remote.has(other) && sameWords(row, old));
					if (otherSource) { await hold(name, 'rename'); continue; }
					const [other, row] = matches[0];
					if (!said && isNoteFile(other)) { const line = await saidWas(other); if (line?.file === name) said = line; }
					await change(async next => { if (next.files[name] !== old.hash || next.files[other]) throw fail('changed', name); await moveCards(next, name, other, said, true); next.files[other] = row.hash; delete next.files[name]; delete next.base[name]; next.base[other] = row; });
				}
			}
			const deferred = new Set(), priorTwins = state.twins || {}, nextTwins = {}, twinHolders = new Map();
			for (const [other, kept] of Object.entries(state.base)) {
				if (!moved.has(other) && state.files[other] === kept.hash && remote.get(other)?.hash === kept.hash) {
					for (const key of new Set([kept.hash, wordsOf(kept)])) twinHolders.set(key, twinHolders.has(key) ? '*' : other);
				}
			}
			for (const [name, row] of remote) {
				let holder = twinHolders.get(row.hash) || twinHolders.get(wordsOf(row));
				const unknown = isNoteFile(name) && !foreignCopy(name) && !state.files[name] && !state.base[name] && !state.pending[name] && !moved.has(name);
				if (unknown && !holder) {
					const line = await saidWas(name);
					if (line && twinHolders.get(line.hash) && state.base[line.file]?.hash === line.hash) holder = line.file;
				}
				const twin = unknown && Boolean(holder && (holder === '*' || holder !== name));
				if (!twin) { twins.delete(name); continue; }
				nextTwins[name] = row.hash;
				if (priorTwins[name] !== row.hash && !twins.has(name + ':' + row.hash)) { twins.add(name + ':' + row.hash); deferred.add(name); }
			}
			const addFolded = buildFoldedIndex([remote.keys(), Object.keys(state.files), Object.keys(state.base), Object.keys(state.pending)], moved);
			const additions = [...remote].filter(([name, row]) => (media(name) || settingsAsset(name) && !row.settingsAssetError || /\.md$/i.test(name) && row.note && !row.note.error) && !row.redacted && !state.files[name] && !state.base[name] && !state.pending[name] && !state.excluded[name] && !state.holds[name] && !moved.has(name) && !deferred.has(name) && !hasFoldedIn(addFolded, name));
			if (additions.length) await change(async next => {
				const reserved = new Set(next.moves.flatMap(row => [row.from, row.to]));
				for (const [name, row] of additions.sort(([a], [b]) => Number(subArea(b)) - Number(subArea(a)) || a.localeCompare(b))) {
					if (next.files[name] || next.base[name] || next.pending[name] || next.excluded[name] || next.holds[name] || reserved.has(name)) continue;
					if (/\.md$/i.test(name) && (!row.note || row.note.error || row.note.links.some(target =>
						!next.files[target] || next.base[target]?.hash !== next.files[target] || next.holds[target] || next.excluded[target] || remote.get(target)?.hash !== next.files[target]))) continue;
					next.files[name] = row.hash; next.base[name] = {...row};
				}
				await guard();
			});
			const codeAliases = [...remote].filter(([name]) => codeFile(name) && !state.files[name] && !state.base[name]);
			const names = new Set([...Object.keys(state.files), ...Object.keys(state.base), ...Object.keys(state.pending), ...remote.keys()]);
			const rank = name => media(name) ? 0 : settingsAsset(name) ? ((!state.files[name] && state.base[name]) || (!remote.has(name) && state.base[name]) ? 3 : 0) : (cardPart(name) || name === SETTINGS) ? 2 : 1;
			if (activeProgress) {
				for (const candidate of names) {
					if (candidate === CARDS || cardPart(candidate) || candidate === SETTINGS || settingsAsset(candidate) || ignoredPath(candidate) || state.excluded[candidate] || state.holds[candidate]) continue;
					const lid = state.files[candidate];
					if (lid && state.base[candidate]?.hash !== lid && remote.get(candidate)?.hash !== lid) {
						uploadTotal++;
						try { uploadBytes += await blobLength(lid); } catch {}
					}
				}
			}
			const subRank = name => !remote.has(name) && state.base[name] ? 0 : 1;
			const activeNames = [...names].sort((a, b) => rank(a) - rank(b) || fold(a).localeCompare(fold(b)) || subRank(a) - subRank(b) || a.localeCompare(b))
				.filter(name => name !== CARDS && !ignoredPath(name) && !state.excluded[name] && !moved.has(name) && !state.holds[name] && !deferred.has(name));
			let firstPutFolded = null;
			const firstPut = name => {
				if (atomic() || courier() || cardPart(name) || name === SETTINGS || state.pending[name] || !state.files[name] || state.base[name] || remote.has(name) || (codeFile(name) && codeAliases.length)) return false;
				firstPutFolded ||= buildFoldedIndex([remote.keys(), Object.keys(state.files), Object.keys(state.base), Object.keys(state.pending)], moved);
				return !hasFoldedIn(firstPutFolded, name);
			};
			const settledAgreedNote = (name, id) => {
				const b = state.base[name];
				if (!b || b.hash !== id || b.redacted || state.pending[name] || state.holds[name] || reborn.has(name)) return false;
				if (remote.get(name) !== b) return false;
				if (subArea(name)) return true;
				if (!/\.md$/i.test(name)) return false;
				const nf = b.note;
				if (!nf || !Array.isArray(nf.external) || nf.error || nf.conflicts || nf.external.length > 0) return false;
				for (let i = 0; i < nf.links.length; i++) {
					const t = nf.links[i], kept = state.files[t];
					if (!kept || state.holds[t] || (!atomic() && state.base[t]?.hash !== kept) || remote.get(t)?.hash !== kept) return false;
				}
				return true;
			};
			const places = new Set();
			if (state.files[CARDS] && !state.excluded[CARDS] && Object.keys(state.files).some(name => cardPart(name) && state.files[name] !== state.base[name]?.hash)) for (const [name, row] of Object.entries(cards(await readBlob(state.files[CARDS])).notes)) {
				const from = row?.was?.file;
				if (from !== name && state.base[name] && state.files[name] && state.files[from] && state.base[from]?.hash === row.was.hash && state.files[from] !== row.was.hash && remote.get(from)?.hash === row.was.hash) places.add(name).add(from);
			}
			if (places.size) {
				await settleCards();
				const passing = cardsHeld().some(reason => reason === 'conflict' ? !heldBefore.includes(reason) : PASSING.has(reason) && !heldBefore.some(before => PASSING.has(before)));
				if (!passing || atomic() || courier() || [...places].every(name => state.base[cardHome(name)]?.hash === state.files[cardHome(name)])) places.clear();
			}
			let cardsSettled = false;
			for (let idx = 0; idx < activeNames.length; idx++) {
				const name = activeNames[idx];
				if (state.excluded[name] || state.holds[name] || places.has(name)) continue;
				if (cardPart(name)) { if (!cardsSettled) { cardsSettled = true; await settleCards(); } continue; }
				if (name !== SETTINGS && state.files[name] && settledAgreedNote(name, state.files[name])) continue;
				const directNoteUpdate = item => !atomic() && !courier() && !cardPart(item) && item !== SETTINGS && /\.md$/i.test(item) &&
					!state.pending[item] && !reborn.has(item) && Boolean(state.files[item]) && Boolean(state.base[item]) &&
					Boolean(remote.get(item)) && state.base[item].hash === remote.get(item).hash && state.base[item].rev === remote.get(item).rev &&
					state.files[item] !== state.base[item].hash && !remote.get(item).redacted;
				const directNoteErase = item => !atomic() && !courier() && !cardPart(item) && item !== SETTINGS && isNoteFile(item) &&
					!state.pending[item] && !state.files[item] && Boolean(state.base[item]) && Boolean(remote.get(item)) &&
					remote.get(item).hash === state.base[item].hash && remote.get(item).rev === state.base[item].rev;
				if (firstPut(name)) {
					const tier = rank(name), slice = [name];
					while (idx + 1 < activeNames.length && rank(activeNames[idx + 1]) === tier && firstPut(activeNames[idx + 1])) slice.push(activeNames[++idx]);
					if (slice.length > 1) {
						const sizes = new Map();
						let waveLimit = TRANSFERS, atIdx = 0;
						while (atIdx < slice.length) {
							const waveCache = new Map();
							waveBlobCache = waveCache;
							try {
							const wave = [];
							let waveBytes = 0;
							while (atIdx < slice.length && wave.length < waveLimit) {
								const cand = slice[atIdx], h = state.files[cand];
								let sz = sizes.get(cand);
								if (sz === undefined) { sz = h ? await blobLength(h) : 0; sizes.set(cand, sz); }
								if (wave.length && waveBytes + sz > TRANSFER_BYTES) break;
								wave.push(cand); waveBytes += sz; atIdx++;
							}
							waveLimit = Math.min(256, waveLimit < 18 ? 18 : waveLimit < 64 ? 64 : waveLimit * 3);
							const admitted = [], waveHolds = [];
							for (const item of wave) {
								try {
									providerPath(item);
									const local = state.files[item];
									if (!local || state.base[item] || remote.has(item) || state.pending[item] || state.excluded[item] || state.holds[item]) continue;
									const prior = Object.values(state.outcomes).findLast(row => row.name === item && row.operation.hash === local && row.receipt.reason === 'unconfirmed' && row.operation.ifAbsent);
									if (prior) { await attempt(item, async () => { if (settingsAsset(item)) await verifySettingsAsset(item, local); await custody(item, local); await publish(item, local, null); }); continue; }
									if (settingsAsset(item)) await verifySettingsAsset(item, local);
									await custody(item, local);
									await blobLength(local);
									admitted.push([item, local, {id: crypto.randomUUID().replaceAll('-', ''), kind: 'put', hash: local, ifAbsent: true, ...(!store.caseInsensitive ? {attempted: true} : {})}]);
								} catch (error) {
									if (['crash', 'cancelled'].includes(error?.code) || reload) throw error;
									waveHolds.push([error.file || item, error.code || 'transfer']);
								}
							}
							if (waveHolds.length && !admitted.length) {
								await change(next => { for (const [f, r] of waveHolds) next.holds[f] = r; next.last = 'waiting'; });
								continue;
							}
							if (!admitted.length) continue;
							await change(next => {
								for (const [f, r] of waveHolds) next.holds[f] = r;
								if (waveHolds.length) next.last = 'waiting';
								for (const [item, local, op] of admitted) {
									if (next.excluded[item] || next.pending[item] || next.files[item] !== local) throw fail('changed', item);
									next.pending[item] = op;
								}
							});
							let toSend = admitted;
							const preMatched = [], preConflicts = [], preHolds = [];
							if (store.caseInsensitive) {
								const survived = [];
								await overlapped(admitted, ([item]) => sizes.get(item), async row => {
									const [item, , op] = row;
									try {
										const seen = await get(item);
										if (seen && seen.hash === op.hash && !seen.redacted) preMatched.push([item, op]);
										else if (seen) preConflicts.push([item, op]);
										else survived.push(row);
									} catch (error) {
										if (['crash', 'cancelled'].includes(error?.code) || reload) throw error;
										preHolds.push([error.file || item, error.code || 'transfer']);
									}
								});
								toSend = survived.map(([item, local, op]) => [item, local, {...op, attempted: true}]);
								if (toSend.length || preMatched.length || preConflicts.length || preHolds.length) {
									await change(next => {
										for (const [item, op] of preMatched) {
											if (!next.excluded[item] && equal(next.pending[item], op)) { next.base[item] = {...remote.get(item)}; delete next.pending[item]; }
										}
										for (const [item, op] of preConflicts) {
											if (equal(next.pending[item], op)) delete next.pending[item];
											next.holds[item] = 'conflict'; next.last = 'waiting';
										}
										for (const [f, r] of preHolds) { next.holds[f] = r; next.last = 'waiting'; }
										for (const [item, , attemptedOp] of toSend) {
											if (next.excluded[item] || !next.pending[item] || next.pending[item].id !== attemptedOp.id) throw fail('changed', item);
											next.pending[item] = attemptedOp;
										}
									});
								}
							}
							if (!toSend.length) continue;
							if (await sendWave(toSend, item => sizes.get(item))) firstPutFolded = null;
							} finally { waveBlobCache = null; waveCache.clear(); }
						}
						continue;
					}
				}
				firstPutFolded = null;
				if (directNoteUpdate(name) || directNoteErase(name)) {
					const tier = rank(name), slice = [name];
					while (idx + 1 < activeNames.length && rank(activeNames[idx + 1]) === tier && (directNoteUpdate(activeNames[idx + 1]) || directNoteErase(activeNames[idx + 1]))) slice.push(activeNames[++idx]);
					if (slice.length > 1) {
						const sizes = new Map();
						for (const item of slice) sizes.set(item, state.files[item] ? await blobLength(state.files[item]) : 0);
						await overlapped(slice, item => sizes.get(item), item => attempt(item, async () => {
							if (state.pending[item] || state.excluded[item] || state.holds[item]) return;
							if (directNoteUpdate(item)) {
								const local = state.files[item], there = remote.get(item);
								await custody(item, local); await publish(item, local, there);
							} else if (directNoteErase(item)) {
								const there = remote.get(item);
								await erase(item, there, true); erasedNotes.add(item);
							}
						}));
						continue;
					}
				}
				if (state.pending[name]) await attempt(name, async () => {
					if (state.pending[name].kind === 'put') await custody(name, state.pending[name].hash);
					await deliver(name);
				});
				if (state.pending[name] || state.holds[name]) continue;
				await attempt(name, async () => {
					const f = fold(name), isDeletedUnedited = x => Boolean(state.base[x] && !remote.has(x) && state.files[x] === state.base[x].hash && !state.pending[x]);
					if (!isDeletedUnedited(name)) for (const other of [...caseFolded(f)]) {
						replicaCounters.caseCompares++;
						if (other !== name && !moved.has(other) && fold(other) === f && !isDeletedUnedited(other)) throw fail('case', name);
					}
					const local = state.files[name], old = state.base[name], there = remote.get(name);
					if (codeFile(name) && (local || old)) {
						const alias = codeAliases.find(([other, row]) => other !== name && !state.files[other] && !state.base[other] && (row.hash === local || row.hash === old?.hash));
						if (alias && await adoptCodeAlias(...alias)) return;
					}
					if (name === SETTINGS) {
						if (there?.settingsError) throw fail(there.settingsError, SETTINGS);
						if (local) await settings(await readBlob(local), {allowExternal: true});
						if (there) await settings(await readBlob(there.hash), {allowExternal: true});
					} else if (settingsAsset(name)) {
						if (there?.settingsAssetError) throw fail(there.settingsAssetError, name);
						if (local) await verifySettingsAsset(name, local);
						if (there) await verifySettingsAsset(name, there.hash);
					}
					if (!local) {
						if (!there) {
							if (old && incomplete.has(placed(name)[0])) return;
							if (old) await change(next => { delete next.base[name]; }); return;
						}
						if (old && there.hash === old.hash && there.rev === old.rev) {
							if (media(name)) for (const [note, id] of Object.entries(state.files)) if ((await scanNote(note, id)).links.includes(name)) throw fail('attachment', name);
							if (/\.md$/i.test(name)) await scanNote(name, there.hash);
							if (media(name)) for (const [note, row] of remote) if (isNoteFile(note) && state.files[note] !== row.hash && state.base[note]?.hash !== row.hash && (await scanNote(note, row.hash)).links.includes(name)) throw fail('attachment', name);
							if (settingsAsset(name)) {
								const sha = name.slice(SETTINGS_AREA.length + 1), remoteSettings = remote.get(SETTINGS);
								if (state.files[SETTINGS] && (await links(SETTINGS, state.files[SETTINGS])).includes(name)) throw fail('attachment', name);
								if (remoteSettings && (state.holds[SETTINGS] || state.files[SETTINGS] !== remoteSettings.hash && state.base[SETTINGS]?.hash !== remoteSettings.hash) &&
									(remoteSettings.settingsExternal || []).includes(sha)) throw fail('attachment', name);
							}
							await erase(name, there); if (isNoteFile(name)) erasedNotes.add(name); return;
						}
						if (old && !await canRestore(name, old.hash)) {
							if (await takeBack(name)) { await change(next => { next.last = 'waiting'; }); return; }
							throw fail('delete', name);
						}
						if (codeFile(name) && await adoptCodeAlias(name, there)) return;
						await custody(name, there.hash); await adopt(name, there.hash, undefined, there.redacted ? null : there);
						if (there.redacted) await publish(name, there.hash, there); return;
					}
					if (!there) {
						if (old && media(name)) {
							if (incomplete.size || Object.keys(state.excluded).some(file => /\.md$/i.test(file))) return;
							const observed = state.seq;
							if (await get(name)) throw fail('listing', name);
							let linked = false;
							for (const [note, id] of Object.entries(state.files)) if ((state.base[note]?.hash !== id || state.pending[note] || state.holds[note] || moved.has(note)) && (await scanNote(note, id)).links.includes(name)) { linked = true; break; }
							if (!linked) for (const [note, row] of remote) if ((await scanNote(note, row.hash)).links.includes(name)) { linked = true; break; }
							if (!linked) {
								if (local !== old.hash) throw fail('delete', name);
								await readBlob(local);
								await change(async next => {
									await guard();
									if (next.seq !== observed || next.files[name] !== local) throw fail('changed', name);
									delete next.files[name]; delete next.base[name];
								}); return;
							}
						}
						if (old && settingsAsset(name)) {
							if (incomplete.has('') || incomplete.has(SETTINGS_AREA)) return;
							const observed = state.seq;
							if (await get(name)) throw fail('listing', name);
							const sha = name.slice(SETTINGS_AREA.length + 1), remoteSettings = remote.get(SETTINGS);
							const linked = Boolean(state.files[SETTINGS] && (await links(SETTINGS, state.files[SETTINGS])).includes(name)) ||
								Boolean(remoteSettings && (remoteSettings.settingsExternal || []).includes(sha));
							if (!linked) {
								if (local !== old.hash) throw fail('delete', name);
								await readBlob(local);
								await change(async next => {
									await guard();
									if (next.seq !== observed || next.files[name] !== local) throw fail('changed', name);
									delete next.files[name]; delete next.base[name];
								}); return;
							}
						}
						if (old && !subArea(name)) {
							if (incomplete.has('')) return;
							if (local !== old.hash && await canRepublish(name, old.hash, local)) {
								await custody(name, local);
								try { await publish(name, local, null); }
								catch (error) {
									if (error?.code !== 'conflict') throw error;
									const taken = await get(name);
									if (!taken || taken.hash === local) throw error;
									await keepBeside(name, local, taken);
								}
								return;
							}
							if (local !== old.hash) throw fail('delete', name);
							if (/\.md$/i.test(name)) await scanNote(name, local);
							await readBlob(local);
							await change(next => { if (next.files[name] !== local) throw fail('changed', name); delete next.files[name]; delete next.base[name]; });
							if (isNoteFile(name)) pulledDeletes.add(name);
							return;
						}
						await custody(name, local); await publish(name, local, null); return;
					}
					if (old && reborn.has(name) && !subArea(name) && local !== old.hash && local !== there.hash && await canRepublish(name, old.hash, local)) {
						if (/\.md$/i.test(name)) await scanNote(name, there.hash);
						await custody(name, local); await keepBeside(name, local, there); return;
					}
					if (media(name) && local !== there.hash && !(old && old.hash === there.hash && old.rev === there.rev)) {
						if (!old && await separateNewMedia(name, local, there)) return;
						await copy(name, there.hash); await copy(name, local); throw fail('conflict', name);
					}
					if (settingsAsset(name) && local !== there.hash) throw fail('unreadable', name);
					if (!old && name !== SETTINGS && !settingsAsset(name) && !/\.md$/i.test(name) && local !== there.hash) {
						try { providerPath(copyTarget(name, local)); }
						catch (error) { await copy(name, there.hash, {publish: false}); throw error; }
						await copy(name, local, {relocate: next => {
							if (next.files[name] !== local) throw fail('changed', name);
							next.files[name] = there.hash; next.base[name] = {...there};
						}});
						return;
					}
					let {hash: id, conflicts, settingsAssets, peerDevice} = await merged(name, local, there, old);
					if (settingsAssets?.length) await stageAndPublishSettingsAssets(settingsAssets);
					await custody(name, id);
					if (conflicts && id !== local && id !== there.hash) return publish(name, id, there, {from: local, peer: there.hash, device: label || state.device, ...(peerDevice ? {peerDevice} : {})});
					if (id !== local || conflicts) await adopt(name, id, local, null, conflicts);
					if (id !== there.hash || there.redacted) await publish(name, id, there); else await agree(name, there);
				});
			}
			if (!cardsSettled && state.files[CARDS]) await settleCards();
			const done = move => !move.native && state.files[move.from] && !state.pending[move.to] && state.base[move.to]?.hash === state.files[move.to] && state.base[move.from] && remote.get(move.from)?.rev === state.base[move.from].rev;
			if (state.moves.some(done)) await change(next => { next.moves = next.moves.filter(move => !done(move)); });
			const due = state.moves.filter(row => !ignoredPath(row.from) && !ignoredPath(row.to) && !row.native && !(store.caseInsensitive && fold(row.from) === fold(row.to)));
			for (const move of due) await attempt(move.to, async () => {
				if (state.holds[move.from] || state.holds[move.to]) throw fail('rename', move.to);
				let origin;
				for (let again = false; ; again = true) {
					origin = await observeMoveSource(state, move.from, remote, get, !atomic() && typeof store.acknowledgeOutbox !== 'function');
					const local = state.files[move.to], old = state.base[move.from], sent = state.pending[move.to];
					const landed = !state.base[move.to] && sent?.ifAbsent && sent.attempted && !sent.atomic && !sent.courier, line = !state.base[move.to] && !landed && old && remote.has(move.to) ? await saidWas(move.to) : null;
					const twice = line?.file === move.from && line.hash === old.hash && line.at !== move.at && await shares(remote.get(move.to).hash, old.hash), agreed = state.base[move.to] || landed && {hash: sent.hash} || twice && old;
					if (!local) throw fail('changed', move.to);
					const other = isNoteFile(move.from) && origin.source && await anotherNote(move, origin.source, old), source = other ? null : origin.source;
					let {hash: next, conflicts} = source ? await merged(move.to, local, source, old) : {hash: local};
					await custody(move.to, next);
					if (source && (next !== local || conflicts || old && source.rev !== old.rev)) await join(move.to, next, local, move.from, source, conflicts);
					const destination = next !== local ? await get(move.to) : remote.get(move.to);
					if (destination && destination.hash !== next && !agreed) {
						if (!isNoteFile(move.to) || state.pending[move.to] || state.batch || state.moves.some(row => row.from === move.to)) throw fail('taken', move.to);
						due.push(await stepAside(move, next)); return;
					}
					if (destination && agreed && destination.hash !== agreed.hash && destination.hash !== next) {
						const mine = next;
						const theirs = landed && new Set(await linesOf(destination.hash)), ours = !landed || (await linesOf(sent.hash)).every(line => theirs.has(line));
						({hash: next, conflicts} = await merged(move.to, mine, destination, ours ? agreed : undefined));
						await custody(move.to, next);
						await join(move.to, next, mine, move.to, destination, conflicts);
					}
					if (!destination && !store.caseInsensitive && move.from !== move.to && fold(move.from) === fold(move.to) &&
						!remote.has(move.to) && await get(move.to)) throw fail('rename', move.to);
					if (destination?.hash !== next) await publish(move.to, next, destination || null); else await agree(move.to, destination);
					if (other) { await change(next => { next.moves = next.moves.filter(row => row.from !== move.from || row.to !== move.to); delete next.base[move.from]; }); return; }
					if (!source || (atomic() || courier()) && state.files[move.from] || await erase(move.from, source) !== false) break;
					if (again) throw fail('rename', move.to);
				}
				if (!atomic() && !courier()) await change(next => finishDirectMove(next, move, origin.upload));
				else await change(next => { if (!next.pending[move.from] && !next.pending[move.to] && next.base[move.to]?.hash === next.files[move.to]) finishDirectMove(next, move, null); });
			});
			for (const [name, id] of Object.entries(state.files)) if (!ignoredPath(name) && /\.md$/i.test(name) && !settledAgreedNote(name, id)) await attempt(name, async () => {
				const {note} = await noteFacts(name, id);
				if (note.error) throw fail(note.error, name);
				if (note.conflicts) throw fail('conflict', name);
				await custody(name, id);
			});
			const cardsBefore = state.files[CARDS], settingsBefore = state.files[SETTINGS];
			await beforeSettled();
			if (state.files[CARDS] !== cardsBefore) await settleCards();
			if (state.files[SETTINGS] && state.files[SETTINGS] !== settingsBefore && !state.holds[SETTINGS] && !incomplete.has('')) {
				await attempt(SETTINGS, async () => {
					if (state.pending[SETTINGS]?.attempted) return;
					if (state.pending[SETTINGS]) await change(next => { if (next.pending[SETTINGS] && !next.pending[SETTINGS].attempted) delete next.pending[SETTINGS]; });
					const local = state.files[SETTINGS], old = state.base[SETTINGS], there = remote.get(SETTINGS);
					if (there?.settingsError) throw fail(there.settingsError, SETTINGS);
					if (local) {
						const parsed = await settings(await readBlob(local), {allowExternal: true});
						if (parsed.external?.length) {
							const needed = [];
							for (const sha of parsed.external) {
								const assetName = SETTINGS_AREA + '/' + sha, assetId = state.files[assetName];
								if (!assetId) throw fail('attachment', SETTINGS);
								needed.push({name: assetName, sha, bytes: await readBlob(assetId)});
							}
							await stageAndPublishSettingsAssets(needed);
						}
					}
					if (!there) { if (!old) { await custody(SETTINGS, local); await publish(SETTINGS, local, null); } }
					else {
						const {hash: id, settingsAssets} = await merged(SETTINGS, local, there, old);
						if (settingsAssets?.length) await stageAndPublishSettingsAssets(settingsAssets);
						await custody(SETTINGS, id);
						if (id !== local) await adopt(SETTINGS, id, local, null);
						if (id !== there.hash) await publish(SETTINGS, id, there); else await agree(SETTINGS, there);
					}
				});
				if (!state.holds[SETTINGS]) {
					for (const name of Object.keys(state.base).filter(n => settingsAsset(n) && !state.files[n] && !state.pending[n] && !state.holds[n])) {
						await attempt(name, async () => {
							const there = remote.get(name), old = state.base[name];
							if (!there || !old || there.hash !== old.hash || there.rev !== old.rev) return;
							const sha = name.slice(SETTINGS_AREA.length + 1), remoteSettings = remote.get(SETTINGS);
							if (state.files[SETTINGS] && (await links(SETTINGS, state.files[SETTINGS])).includes(name)) return;
							if (remoteSettings && (remoteSettings.settingsExternal || []).includes(sha)) return;
							ensureSettingsArea();
							await erase(name, there);
						});
					}
				}
			}
			if (atomic()) await change(next => { if (!next.batch) for (const [name, operation] of Object.entries(next.pending)) if (operation.atomic && cardPart(name) && !pendingCurrent(next, {name, operation})) delete next.pending[name]; });
			if (atomic()) for (;;) {
				const entries = Object.entries(state.pending).filter(([, row]) => row.atomic).map(([name, operation]) => ({name, operation}));
				if (!entries.length) break;
				const rank = row => row.operation.kind === 'put' ? subArea(row.name) ? 0 : 1 : subArea(row.name) ? 3 : 2;
				entries.sort((a, b) => rank(a) - rank(b));
				const selected = await pack(entries);
				await change(async next => {
					if (next.batch || selected.some(row => !equal(next.pending[row.name], row.operation) || !pendingCurrent(next, row))) throw fail('batch_pending');
					const head = batchHead(next, place, null);
					next.batch = {id: crypto.randomUUID().replaceAll('-', ''), place, ...head, ...(selected.length < entries.length ? {more: true} : {}), intent: await batchIntent(next), operations: structuredClone(selected)};
				});
				if (typeof store.commitBatch !== 'function') break;
				if (!await completeCohort()) break;
				await change(next => { delete next.batch; next.moves = next.moves.filter(move => next.base[move.from] || next.base[move.to]?.hash !== next.files[move.to]); });
			}
			await change(next => {
				const keptTwins = Object.fromEntries(Object.entries(nextTwins).filter(([name]) => !next.files[name]));
				if (Object.keys(keptTwins).length) next.twins = keptTwins; else delete next.twins;
				for (const [name, row] of Object.entries(next.base)) {
					const facts = inspected.get(name);
					if (!row.note && facts?.hash === row.hash) next.base[name] = {...row, note: facts.note};
				}
				const settled = !deferred.size && !(next.refusal && !next.head) && !Object.keys(next.holds).length && !Object.keys(next.pending).length && !next.moves.length &&
					(atomic() || typeof store.acknowledgeOutbox === 'function' || [...moved].every(name => !remote.has(name) || next.files[name] || next.excluded[name])) &&
					Object.entries(next.files).every(([name, id]) => name === CARDS || ignoredPath(name) || next.base[name]?.hash === id) && Object.keys(next.base).every(name => ignoredPath(name) || next.files[name]);
				if (settled) {
					const finished = now();
					if (next.last !== 'synced' || next.seq !== started || finished - next.syncedAt >= 300000) next.syncedAt = finished;
				}
				next.last = settled ? 'synced' : 'waiting';
			});
		} finally { activeCensus = null; inspected.clear(); await store.endPoll?.(); }
		return status();
	}
	let activeProgress = null;
	function sync({onProgress = null} = {}) {
		if (typeof onProgress === 'function') activeProgress = onProgress;
		if (running) return running;
		running = run().catch(async error => {
			if (error?.code === 'crash') { fault = 'crash'; throw error; }
			fault = error?.code || 'transfer';
			try { await hold(error.file || '', fault); fault = null; } catch {}
			return status();
		}).finally(() => { running = null; activeProgress = null; });
		return running;
	}
	async function publishCopy(name, bytes) {
		path(name);
		if (!media(name)) throw fail('attachment', name);
		if (!(bytes instanceof Uint8Array)) throw fail('bytes', name);
		bytes = bytes.slice();
		const id = await hash(bytes);
		await change(async next => {
			await admission();
			if (next.excluded[name] || !await allows(name)) throw fail('locked', name);
			if (next.files[name] && next.files[name] !== id) throw fail('taken', name);
			next.files[name] = await blob(bytes); mark(next, name);
		});
		await sync(); await queue; await admission();
		if (state.files[name] !== id || state.base[name]?.hash !== id || state.pending[name] || state.holds[name]) throw fail('readback', name);
		return {name, sha256: id, rev: state.base[name].rev};
	}
	await open();
	async function recoverPulled(name, id, base = null, {to, remove: trashed = false} = {}) {
		path(name); if (to !== undefined) path(to); await readBlob(id);
		const restored = base && typeof base.rev === 'string' && base.rev
			? {hash: id, rev: base.rev, ...(Number.isSafeInteger(base.size) && base.size >= 0 ? {size: base.size} : {}), ...(typeof base.id === 'string' && base.id ? {id: base.id} : {})}
			: {hash: id, rev: 'pulled'};
		await change(async next => {
			if (next.files[name] || next.base[name] || next.excluded[name]) return;
			if (to !== undefined && (to === name || next.files[to] || next.excluded[to])) return;
			next.files[name] = id; next.base[name] = restored;
			if (to !== undefined) {
				await moveCards(next, name, to);
				next.files[to] = id; delete next.files[name];
				next.moves.push({from: name, to});
				mark(next, name); mark(next, to);
			} else if (trashed) {
				delete next.files[name]; discardTrashedMoves(next);
				mark(next, name);
			}
		});
	}
	async function saveBatch(items = [], removals = [], inclusions = []) {
		for (const name of inclusions) path(name);
		for (const [name, bytes] of items) { path(name); if (!(bytes instanceof Uint8Array)) throw fail('bytes', name); }
		for (const name of removals) path(name);
		if (!items.length && !removals.length && !inclusions.length) return;
		return change(async next => {
			await admission();
			for (const name of inclusions) delete next.excluded[name];
			if (items.length > 0 && typeof disk.putMany === 'function') {
				const prepared = [], toWrite = [];
				for (const [name, raw] of items) {
					const check = allows(name);
					if (next.excluded[name] || !(typeof check === 'boolean' ? check : await check)) throw fail('locked', name);
					const bytes = raw.slice(), id = await hash(bytes), key = ROOT + 'bytes/' + id, old = await disk.get(key);
					if (!same(old, bytes)) {
						if (old != null && (!(old instanceof Uint8Array) || await hash(old) !== id)) {
							const keeps = row => operationHashes(row).includes(id) || row.dependencies?.some(dep => dep.sha256 === id);
							if (Object.values(state.files).includes(id) || ['base', 'merges'].some(map => Object.values(state[map]).some(row => row.hash === id)) ||
								Object.values(state.pending).some(keeps) || Object.values(state.outcomes).some(row => keeps(row.operation)) ||
								state.batch?.operations.some(row => keeps(row.operation)) || Object.keys(state.copies).some(key => key.endsWith(':' + id))) throw fail('storage', name);
						}
						toWrite.push([key, bytes, name]);
					}
					prepared.push([name, id, bytes.length]);
				}
				if (toWrite.length) {
					await disk.putMany(toWrite.map(([key, bytes]) => [key, bytes]));
					for (const [key, bytes, name] of toWrite) if (!same(await disk.get(key), bytes)) throw fail('storage', name);
				}
				for (const [name, id, len] of prepared) {
					rememberSize(id, len);
					next.files[name] = id; delete next.merges[name]; mark(next, name);
				}
			} else for (const [name, bytes] of items) {
				if (next.excluded[name] || !await allows(name)) throw fail('locked', name);
				next.files[name] = await blob(bytes.slice(), name); delete next.merges[name]; mark(next, name);
			}
			for (const name of removals) {
				delete next.files[name]; delete next.merges[name];
				const move = next.moves.find(row => row.to === name);
				if (move && !move.native) next.moves.splice(next.moves.indexOf(move), 1);
				mark(next, name);
			}
		});
	}
	return Object.freeze({save, saveBatch, remove, rename, attach, sync, status, files, hold, settle, settleBatch, settleBatchRefusal: proof => settleBatchRefusal(proof), acknowledge, retire, publishCopy, batch, recoverPulled,
		snapshot() { return cloneState(state); },
		peek() { return state; },
		async include(name) { path(name); await change(next => { delete next.excluded[name]; }); },
		async exclude(names) {
			names.forEach(path);
			await change(next => { if (next.moves.some(move => move.native && [move.from, move.to, move.native.from, move.native.to].some(name => names.includes(name)))) throw fail('retire'); for (const name of names) {
				inspected.delete(name);
				if (name === CARDS) for (const map of ['files', 'base', 'pending', 'holds']) for (const part of Object.keys(next[map])) if (cardPart(part)) delete next[map][part];
				next.excluded[name] = true; delete next.files[name]; delete next.base[name]; delete next.pending[name]; delete next.holds[name]; delete next.merges[name];
				if (next.twins) { delete next.twins[name]; if (!Object.keys(next.twins).length) delete next.twins; }
				next.moves = next.moves.filter(move => move.from !== name && move.to !== name); next.last = 'waiting';
			} });
		},
		async operations() {
			await queue;
			return Promise.all(Object.entries(state.pending).map(async ([name, row]) => {
				const [area, leaf] = placed(name);
				return {operation: {id: row.id, op: row.kind, name: leaf, area: area || 'notes', sha256: row.hash,
					condition: row.ifAbsent ? {ifAbsent: true} : {ifRev: row.ifRev}, ...(row.dependencies ? {dependencies: structuredClone(row.dependencies)} : {})}, bytes: await readBlob(row.hash)};
			}));
		},
		async restart() { if (running) await running.catch(() => {}); await queue; await open(); return this; },
	});
}
