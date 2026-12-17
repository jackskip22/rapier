// SPDX-License-Identifier: AGPL-3.0-only
import {isNoteFile, isAttachmentName, cleanAgent, cleanRemind} from './model.mjs';
import {validRecordingName} from './audio.mjs';
import {plainIgnoredName, plainName} from './plain-store.mjs';
import {scanLinks, resolveAssetPath} from './links.mjs';
import {addSiblingLinkLine, siblingHref, renameSiblings} from './sibling-links.mjs';
import {ensureMarkdownParser} from '../spec/md-parser-runtime.mjs';
import {escapeImageAlt, markdownParser, markdownBodyOffset, eachBlockWindow} from '../spec/md-assets.mjs';
import {MARKER as COMMENT_MARKER} from '../spec/md-comments.mjs';
import {canonicalNote, mergeText, inspectTextConflicts} from '../kit/ledger/text-merge.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {observeMoveSource, finishDirectMove} from './sync-replica-first-upload.mjs';
import {reconcileCreated} from './sync-created-observation.mjs';
import {reconcileCaseNames} from './sync-case-rename.mjs';
import {decodePersonalAssetBlob, decodePersonalSettings, encodePersonalSettingsWithAssets, mergePersonal, PERSONAL_SETTINGS_INLINE_CAP} from './personal.mjs';

import {replicaPath as path, readReplicaJournal, readReplicaCheckpoint, replicaMediaCopies, lockReplicaCheckpoint} from './sync-checkpoint.mjs';
export {readReplicaJournal, readReplicaCheckpoint, replicaMediaCopies, lockReplicaCheckpoint};
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const HEX = Array.from({length: 256}, (_, i) => i.toString(16).padStart(2, '0'));
const ROOT = '.rapier-sync-core/', CARDS = '.rapier-cards.json', SETTINGS = '.rapier-settings.json', SETTINGS_AREA = '.rapier-settings';
const fold = s => s.normalize('NFC').toLowerCase();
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
const media = name => /^(attachments|audio)\//.test(name);
const settingsAsset = name => /^\.rapier-settings\/[a-f0-9]{64}$/.test(name);
const subArea = name => media(name) || settingsAsset(name);
const foreignCopy = name => /\([^\r\n]*conflicted copy[^()]*\)|\(conflict \d{4}-\d{2}-\d{2}|(?:^|\.)sync-conflict-|-(?:DESKTOP|LAPTOP|WIN)-[A-Za-z0-9-]+(?=\.[^.]+$)/i.test(name);
const outsideSidecar = (area, name) => !area && (/^\.(?:obsidian|trash|stfolder|stversions|stignore|git|github|rapier)$/i.test(name) || (/^\.rapier-(?:cards|settings|sync)(?=[ .-])/i.test(name) && foreignCopy(name))) || /^\.syncthing\..+\.tmp$/i.test(name);
const codeFile = name => name !== CARDS && name !== SETTINGS && !subArea(name) && !/\.md$/i.test(name);
const revision = value => typeof value === 'string' && /^[\x20-\x7e]{1,256}$/.test(value);
const headRevision = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const COHORT_OPERATIONS = 512, COHORT_BYTES = 8 * 1024 * 1024;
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
const ignoredPath = name => plainIgnoredName(subArea(name) ? name.slice(name.indexOf('/') + 1) : name.slice(name.lastIndexOf('/') + 1));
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
const KNOWN_CARD_NOTE_KEYS = new Set(['at', 'pinned', 'colour', 'category', 'archived', 'order', 'skill', 'kind', 'agent', 'remind', 'remindDone', 'remindDoneFor', 'remindSnoozedUntil', 'by', 'writers']);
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
function cards(bytes) {
	let value;
	try { value = JSON.parse(td.decode(bytes)); } catch { throw fail('unreadable', CARDS); }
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
function mergeCards(base, local, remote, moves = []) {
	const before = base ? cards(base) : {notes: {}, sections: null}, a = cards(local), b = cards(remote), notes = {};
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
		for (const field of ['pinned', 'colour', 'category', 'archived', 'order', 'kind']) {
			const lc = old ? l[field] !== old[field] : Boolean(l[field]), rc = old ? r[field] !== old[field] : Boolean(r[field]);
			const placed = l.order && r.order && l.order !== r.order;
			const val = field === 'order' && !old ? placed ? l.at !== r.at ? (l.at < r.at ? r.order : l.order) : (l.order < r.order ? l.order : r.order) : r[field] || l[field] :
				rc && (!lc || l.at < r.at) ? r[field] : l[field];
			if (val !== undefined && (field !== 'kind' || val !== '')) out[field] = val;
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
	return te.encode(JSON.stringify({version: 1, notes, sections, ...(collapsed ? {collapsed} : {}), ...(devices ? {devices} : {}), ...rootExtra}));
}

export async function replica({disk, store = null, now = Date.now, guard: admission = () => {}, beforeSettled = () => {}, allows = () => true, canRestore = () => false, canRepublish = () => false, device: label = null, settingsInlineCap = PERSONAL_SETTINGS_INLINE_CAP}) {
	if (!disk || !['get', 'put', 'delete', 'keys'].every(key => typeof disk[key] === 'function')) throw fail('disk');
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
			const dirtyFiles = new Set();
			next.files = new Proxy(state.files, {
				get(t, prop) { return Reflect.get(rawFiles || t, prop, rawFiles || t); },
				has(t, prop) { return Reflect.has(rawFiles || t, prop); },
				ownKeys(t) { return Reflect.ownKeys(rawFiles || t); },
				getOwnPropertyDescriptor(t, prop) { return Reflect.getOwnPropertyDescriptor(rawFiles || t, prop); },
				set(t, prop, val) {
					if (!rawFiles) rawFiles = {...t};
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
	const mark = (next, name) => { if (!store || !ignoredPath(name)) next.last = store ? 'waiting' : 'saved'; delete next.holds[name]; inspected.delete(name); };
	async function moveCards(next, from, to) {
		if (!next.files[CARDS]) return;
		let value;
		try { value = cards(await readBlob(next.files[CARDS])); }
		catch (error) { if (['newer', 'unreadable'].includes(error?.code)) return; throw error; }
		if (!Object.hasOwn(value.notes, from)) return;
		if (Object.hasOwn(value.notes, to) && !equal(value.notes[to], value.notes[from])) throw fail('taken', CARDS);
		value.notes[to] = value.notes[from]; delete value.notes[from];
		next.files[CARDS] = await blob(te.encode(JSON.stringify(value)));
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
	async function rename(from, to) {
		path(from); path(to);
		if (from === to) return;
		return change(async next => {
			if (!next.files[from]) throw fail('missing', from);
			if (next.files[to]) throw fail('taken', to);
			await moveCards(next, from, to);
			next.files[to] = next.files[from]; delete next.files[from];
			if (next.merges[from]) { next.merges[to] = next.merges[from]; delete next.merges[from]; }
			const move = next.moves.find(row => row.to === from);
			if (move && move.from === to && !move.native) next.moves.splice(next.moves.indexOf(move), 1);
			else if (move) move.to = to;
			else if (next.base[from] || next.pending[from]) next.moves.push({from, to});
			mark(next, from); mark(next, to);
		});
	}
	async function attach(note, file, bytes) {
		path(note);
		if (!/\.md$/i.test(note)) throw fail('attachment', note);
		const name = path('attachments/' + file); bytes = bytes.slice();
		return change(async next => {
			if (!next.files[note]) throw fail('missing', note);
			const id = await blob(bytes);
			if (next.files[name] && next.files[name] !== id) throw fail('taken', name);
			let text;
			const stored = await readBlob(next.files[note]);
			try { text = canonicalNote(td.decode(stored)); } catch { throw fail('unreadable', note); }
			const format = unsupportedNoteFormat(text);
			if (format) throw fail(format, note);
			if (!scanLinks(text).some(link => !link.unresolvedDecode && resolveAssetPath(note, link.dest).path === name))
				next.files[note] = await blob(te.encode(addSiblingLinkLine(text, '[' + escapeImageAlt(file) + '](' + siblingHref('attachments', file) + ')')));
			next.files[name] = id; mark(next, name);
		});
	}
	function status() {
		const attention = Object.entries(state.holds).map(([name, reason]) => ({name, reason}));
		if (fault) attention.push({name: '', reason: fault});
		if (cachedStatusState !== state) {
			const fKeys = Object.keys(state.files);
			let diff = false;
			for (let i = 0; i < fKeys.length; i++) {
				const name = fKeys[i];
				if (!ignoredPath(name) && state.base[name]?.hash !== state.files[name]) { diff = true; break; }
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
		for (const [name, id] of Object.entries(state.files)) Object.defineProperty(out, name, {value: await readBlob(id), enumerable: true});
		return out;
	}
	const hold = (name, reason) => change(next => { next.holds[name] = reason; next.last = 'waiting'; });
	const agree = (name, row) => {
		if (row.redacted) throw fail('readback', name);
		if ((state.base[name] === row || equal(state.base[name], row)) && !(name === CARDS && state.cardsRemote)) return;
		return change(next => { next.base[name] = {...row}; if (name === CARDS) delete next.cardsRemote; });
	};
	async function mergeNote(name, base, local, peer, device = label || state.device, peerDevice = '') {
		const theirsId = typeof peerDevice === 'string' && DEVICE_ID_RE.test(peerDevice) && peerDevice !== device && peerDevice !== 'files' ? peerDevice : 'files';
		const result = mergeText(base ? td.decode(await readBlob(base)) : null, td.decode(await readBlob(local)),
			td.decode(await readBlob(peer)), {oursId: device, theirsId});
		return {hash: await blob(te.encode(result.text), name), conflicts: result.conflicts, ...(theirsId !== 'files' ? {peerDevice: theirsId} : {})};
	}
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
			if (kept) next.holds[name] = reason;
			else {
				if (operation.kind === 'put') { next.base[name] = {hash: operation.hash, rev, size: bytes.length, ...await noteFacts(name, operation.hash, bytes)}; if (name === CARDS) delete next.cardsRemote; }
				else delete next.base[name];
				if (['offline', 'network', 'timeout', 'transfer', 'readback', 'browser_blocked', 'reply_unreadable', 'cookies_blocked'].includes(next.holds[name])) delete next.holds[name];
			}
			next.last = 'waiting';
		});
		return acknowledge();
	}
	async function settleBatch(envelope) {
		let proof;
		try { proof = structuredClone(envelope); } catch { throw fail('batch_receipt'); }
		if (!proof || Object.keys(proof).sort().join(',') !== 'commit,expectedHead,id,place,receipts,tree' ||
			!headRevision(proof.commit) || !headRevision(proof.tree) || !headRevision(proof.expectedHead) || proof.commit === proof.expectedHead || !Array.isArray(proof.receipts)) throw fail('batch_receipt');
		await confirm(proof.receipts.map(row => row?.id), async next => {
			await admission();
			if (!store || store.place !== next.place || proof.place !== next.place) throw fail('batch_receipt');
			if (next.publication?.id === proof.id) { if (!equal(next.publication, proof)) throw fail('batch_receipt'); return; }
			const batch = next.batch;
			if (!batch || proof.id !== batch.id || proof.place !== batch.place || proof.expectedHead !== batch.expectedHead || proof.receipts.length !== batch.operations.length) throw fail('batch_receipt');
			const verified = [];
			for (let index = 0; index < batch.operations.length; index++) {
				const {name, operation} = batch.operations[index], receipt = proof.receipts[index];
				if (!receipt || Object.keys(receipt).sort().join(',') !== 'id,rev,sha256' || receipt.id !== operation.id ||
					!equal(next.pending[name], operation) || next.excluded[name] || next.outcomes[operation.id]) throw fail('batch_receipt');
				const bytes = await readBlob(operation.hash);
				if (operation.kind === 'put' ? receipt.sha256 !== operation.hash || receipt.rev !== await gitRevision(bytes) :
					receipt.rev !== null || receipt.sha256 !== null || operation.ifRev !== await gitRevision(bytes)) throw fail('batch_receipt');
				verified.push({name, operation, receipt, size: bytes.length});
			}
			await admission(); if (store.place !== next.place) throw fail('destination');
			next.publication = proof;
			next.head = {place: next.place, observed: batch.observedHead, current: proof.commit};
			for (const {name, operation, receipt, size} of verified) {
				next.outcomes[operation.id] = {name, operation, receipt, cohort: batch.id, disposition: 'verified', acknowledged: typeof store.acknowledgeOutbox !== 'function'};
				delete next.pending[name];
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
			if (next.refusal?.id === proof.id) { if (!equal(next.refusal, proof)) throw fail('batch_receipt'); return; }
			const batch = next.batch;
			if (!batch || proof.id !== batch.id || proof.place !== batch.place || proof.expectedHead !== batch.expectedHead ||
				!batch.operations.length || proof.operations.length !== batch.operations.length ||
				(typeof store.commitBatch === 'function' ? !originalDispatch || !batch.attempted : typeof store.batchRefusals !== 'function')) throw fail('batch_receipt');
			for (let index = 0; index < batch.operations.length; index++) {
				const {name, operation} = batch.operations[index], member = proof.operations[index];
				if (!member || Object.keys(member).sort().join(',') !== 'id,sha256' || member.id !== operation.id || member.sha256 !== operation.hash ||
					!equal(next.pending[name], operation) || next.excluded[name] || next.outcomes[operation.id]) throw fail('batch_receipt');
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
		const staleBare = list => Array.isArray(list) && list.some(e => typeof e === 'string' && !e.includes('/') && (hasMedia('attachments/' + e) || hasMedia('audio/' + e)));
		const known = state.base[name];
		if (known?.hash === id && Array.isArray(known.note?.external) && !staleBare(known.note.external)) return {note: known.note};
		if (inspected.get(name)?.hash !== id || staleBare(inspected.get(name)?.note?.external)) {
			const body = bytes || await readBlob(id);
			let note, text;
			try { text = canonicalNote(td.decode(body)); }
			catch { note = {error: 'unreadable'}; }
			if (!note) try {
				const format = unsupportedNoteFormat(text);
				if (format) throw fail(format, name);
				const external = new Set();
				const links = scanLinks(text).flatMap(link => {
					if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link.dest)) return [];
					const isWiki = (link.kind === 'wikilink' || link.kind === 'embed') && !/^(?:\.{1,2})(?:[\\/]|$)/.test(link.dest);
					const resolved = resolveAssetPath(name, link.dest), dest = resolved.path || '';
					if (media(dest)) { path(dest); return [dest]; }
					if (isWiki) {
						const rootDest = resolveAssetPath('', link.dest).path || '';
						if (media(rootDest)) { path(rootDest); return [rootDest]; }
						if (rootDest && !rootDest.includes('/') && !isNoteFile(rootDest)) {
							const att = 'attachments/' + rootDest, aud = 'audio/' + rootDest;
							if (isAttachmentName(rootDest) && hasMedia(att)) return [att];
							if (validRecordingName(rootDest) && hasMedia(aud)) return [aud];
						}
					}
					if (['audio', 'video', 'source'].includes(link.tag)) throw fail('attachment', name);
					if (link.image && !noteEmbed(link, dest)) external.add(resolved.outside ? link.dest : dest);
					return [];
				});
				note = {links, external: [...external], conflicts: inspectTextConflicts(text).length > 0};
			} catch (error) {
				note = {error: error.code || 'transfer'};
			}
			inspected.set(name, {hash: id, note});
		}
		return {note: inspected.get(name).note};
	}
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
		const slash = subArea(name) ? name.indexOf('/') : -1;
		return {id: row.id, op: row.kind, name: slash < 0 ? name : name.slice(slash + 1), area: slash < 0 ? 'notes' : name.slice(0, slash),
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
	const dependenciesCurrent = (next, row) => (row.dependencies || []).every(dep => next.files[dep.area + '/' + dep.name] === dep.sha256 && !next.excluded[dep.area + '/' + dep.name]);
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
		if (held.attempted) {
			if (typeof store.readBatch === 'function') proof = await store.readBatch(manifest, bodies);
			if (!proof) { await hold('', 'unconfirmed'); return false; }
		} else {
			let nameError;
			await change(async next => {
				if (!equal(next.batch, held) || !equal(held.intent, await batchIntent(next)) || held.operations.some(row => next.excluded[row.name] || !equal(next.pending[row.name], row.operation))) throw fail('batch_pending');
				const names = new Set(held.operations.flatMap(row => [row.name, ...(row.operation.dependencies || []).map(dep => dep.area + '/' + dep.name)]));
				nameError = holdNameRefusals(next, names, false);
				if (nameError) return;
				await admission(); if (store.place !== held.place) throw fail('destination');
				next.batch.attempted = true;
			});
			if (nameError) throw nameError;
			await admission(); if (store.place !== held.place) throw fail('destination');
			try { proof = await store.commitBatch(manifest, bodies); }
			catch (error) {
				if (error?.uncommitted === true && typeof store.acknowledgeOutbox !== 'function') await change(next => {
					if (next.batch?.id !== held.id) return;
					delete next.batch; delete next.head;
					for (const [name, row] of Object.entries(next.pending)) if (row.atomic) delete next.pending[name];
				});
				throw error;
			}
			if (proof?.reason === 'head_changed') { await settleBatchRefusal(proof, true); return false; }
		}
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
				queued.add(row.name); for (const dep of row.operation.dependencies || []) queued.add(dep.area + '/' + dep.name);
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
			discardTrashedMoves(next);
			if (Object.entries(next.holds).some(([name, reason]) => name || !['offline', 'network', 'timeout', 'server'].includes(reason))) throw fail('attention');
			const entries = [], linked = new Set(), dependencies = new Map();
			for (const [name, id] of Object.entries(next.files)) {
				if (ignoredPath(name)) continue;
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
					if (name === CARDS) cards(body);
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
						const depSize = next.base[target]?.hash === depHash && Number.isSafeInteger(next.base[target].size) ? next.base[target].size : await blobLength(depHash), slash = target.indexOf('/');
						required.push({area: target.slice(0, slash), name: target.slice(slash + 1), sha256: depHash, size: depSize});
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
				if (ignoredPath(name) || nativeMoves.some(move => [move.from, move.to, move.native?.from, move.native?.to].includes(name))) continue;
				const local = next.files[name], old = next.base[name];
				if (local === old?.hash) continue;
				if (next.excluded[name] || !await allows(name)) throw fail('locked', name);
				if (name === CARDS && !old && next.cardsRemote || old && !revision(old.rev)) throw fail('revision', name);
				if (local && old && subArea(name)) throw fail('conflict', name);
				if (!local && subArea(name) && linked.has(name)) throw fail('attachment', name);
				const id = local || old.hash; await blobLength(id);
				const prior = local && !old && Object.values(next.outcomes).findLast(row => row.name === name && row.operation.hash === id && row.receipt.reason === 'unconfirmed' && row.operation.ifAbsent);
				if (prior?.operation?.retry) throw fail('unconfirmed', name);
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
			state.outcomes[row.operation.id]?.disposition === 'kept' || state.excluded[row.name] || row.operation.dependencies.some(dep => state.excluded[dep.area + '/' + dep.name]))) throw fail('batch_pending');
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
		if (typeof store.batchRefusals === 'function') { await guard(); for (const proof of await store.batchRefusals()) await settleBatchRefusal(proof); }
		if (atomic() && typeof store.batchReceipts === 'function') { await guard(); for (const envelope of await store.batchReceipts()) await settleBatch(envelope); }
		if (typeof store.receipts === 'function') { await guard(); for (const receipt of await store.receipts()) await settle(receipt); }
		if (typeof store.acknowledgeOutbox === 'function') await acknowledge();
		if (state.batch) {
			if (state.batch.expectedHead && typeof store.commitBatch === 'function' && !await completeCohort()) return status();
			if (state.batch.operations.some(({operation: row}) => !state.outcomes[row.id]?.acknowledged)) return status();
			await change(next => { const refused = next.refusal?.id === next.batch.id; delete next.batch; if (!refused) next.moves = next.moves.filter(move => next.base[move.from] || next.base[move.to]?.hash !== next.files[move.to]); });
		}
		await change(next => {
			discardTrashedMoves(next);
			next.holds = {};
			for (const row of Object.values(next.outcomes)) if (row.disposition === 'kept' && row.receipt.reason === 'too_large' &&
				row.operation.kind === 'put' && next.files[row.name] === row.operation.hash) next.holds[row.name] = 'too_large';
			holdNameRefusals(next, new Set([...Object.keys(next.files), ...Object.keys(next.base), ...Object.keys(next.pending)]));
			if (next.last !== 'synced') next.last = 'waiting';
		});
		const areas = new Map([['', store]]), remote = new Map(), census = activeCensus = new Map(), refused = new Map(), incomplete = new Set();
		const ensureSettingsArea = () => {
			if (!areas.has(SETTINGS_AREA) && typeof store.area === 'function') areas.set(SETTINGS_AREA, store.area(SETTINGS_AREA));
		};
		const at = name => { const slash = subArea(name) ? name.indexOf('/') : -1; return slash < 0 ? [store, name] : [areas.get(name.slice(0, slash)), name.slice(slash + 1)]; };
		async function get(name) {
			providerPath(name);
			await guard();
			const [target, leaf] = at(name);
			if (!target) throw fail('area', name);
			const pending = state.pending[name];
			const got = await target.get(leaf, pending ? {operationId: pending.id, after: pending.after} : undefined);
			await guard();
			if (got === null) { remote.delete(name); return null; }
			if (!(got?.bytes instanceof Uint8Array) || typeof got.rev !== 'string' || !got.rev) throw fail('transfer', name);
			const listed = census.get(name);
			if (listed?.rev === got.rev && Number.isSafeInteger(listed.size) && listed.size !== got.bytes.length) throw fail('transfer', name);
			let bytes = got.bytes, redacted = false, cardsError = null, settingsError = null, settingsExternal = null, settingsAssetError = null;
			if (name === CARDS) {
				try {
					const value = cards(bytes);
					for (const file of Object.keys(value.notes)) if (!await allows(file)) { delete value.notes[file]; redacted = true; }
					if (redacted) bytes = te.encode(JSON.stringify(value));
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
		async function deliver(name, observed, again = false, batched = false) {
			let op = state.pending[name];
			if (!op) return true;
			if (atomic()) { if (!op.atomic) throw fail('pending', name); return true; }
			if (courier() && op.courier && !op.attempted) return true;
			const [target, leaf] = at(name), seen = observed !== undefined ? observed : await get(name);
			const current = () => { if (state.excluded[name] || !equal(state.pending[name], op)) throw fail('changed', name); };
			current();
			if (op.kind === 'put') {
				if (seen?.hash !== op.hash || seen?.redacted) {
					if (op.ifAbsent ? seen : !seen || seen.rev !== op.ifRev) {
						await change(next => { if (equal(next.pending[name], op)) delete next.pending[name]; });
						throw fail('conflict', name);
					}
					if (op.attempted) {
						if (op.ifAbsent && op.retry) throw fail('unconfirmed', name);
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
					try { receipt = await target.put(leaf, bytes, {...(op.ifAbsent ? {ifAbsent: true} : {ifRev: op.ifRev}), operationId: op.id, after: op.after}); }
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
					const back = await get(name);
					await guard(); current();
					if (back?.redacted || back?.hash !== op.hash || back.rev !== receipt?.rev) throw fail('readback', name);
				}
				await confirm([op.id], next => {
					if (next.excluded[name] || !equal(next.pending[name], op)) throw fail('changed', name);
					next.base[name] = {...remote.get(name)}; delete next.pending[name];
				});
			} else {
				if (seen) {
					if (seen.rev !== op.ifRev || seen.hash !== op.hash) {
						const image = state;
						if (seen.rev === op.ifRev || !isNoteFile(name) || image.files[name] ||
							image.base[name]?.rev !== op.ifRev || image.base[name].hash !== op.hash || image.moves.some(move => move.from === name || move.to === name) ||
							typeof store.receipts === 'function' || typeof store.acknowledgeOutbox === 'function' || !await canRestore(name, op.hash)) throw fail('conflict', name);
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
			if (prior?.operation.retry) throw fail('unconfirmed', name);
			const dependencies = [];
			if (atomic() || courier()) for (const target of await links(name, id, linkSources(name))) { const slash = target.indexOf('/'); dependencies.push({area: target.slice(0, slash), name: target.slice(slash + 1), sha256: state.files[target], size: (await readBlob(state.files[target])).length}); }
			const directBatched = !waited && !prior && !merge && !atomic() && !courier() && (!was || !was.redacted);
			await (directBatched ? batchChange : change)(next => {
				if (merge && (next.excluded[name] || next.files[name] !== merge.from)) throw fail('changed', name);
				if (directBatched && (next.excluded[name] || next.pending[name])) throw fail('changed', name);
				next.pending[name] = {id: crypto.randomUUID().replaceAll('-', ''), kind: 'put', hash: id, ...(was ? {ifRev: was.rev} : {ifAbsent: true}), ...(merge ? {merge} : {}), ...(atomic() ? {atomic: true, dependencies} : courier() ? {courier: true, dependencies} : {}), ...(prior ? {retry: true, after: prior.operation.id} : {})};
			});
			const delivered = await deliver(name, waited || prior || store.caseInsensitive ? undefined : was || null, false, directBatched);
			if (activeProgress && name !== CARDS && name !== SETTINGS && !settingsAsset(name)) {
				uploadDone++;
				const total = Math.max(uploadTotal, uploadDone);
				try { activeProgress({done: uploadDone, total, bytes: uploadBytes, fraction: total ? uploadDone / total : 1, name}); } catch {}
			}
			return delivered;
		}
		async function erase(name, was, batched = false) {
			providerPath(name);
			const waited = !!state.pending[name];
			const useBatch = batched && !waited && !atomic() && !courier();
			await (useBatch ? batchChange : change)(next => {
				if (useBatch && (next.excluded[name] || next.pending[name])) throw fail('changed', name);
				next.pending[name] = {id: crypto.randomUUID().replaceAll('-', ''), kind: 'remove', hash: was.hash, ifRev: was.rev, ...(atomic() ? {atomic: true, dependencies: []} : courier() ? {courier: true, dependencies: []} : {})};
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
		function copyTarget(name, id) {
			const key = name + ':' + id;
			let target = state.copies[key];
			if (!target) {
				const slash = name.lastIndexOf('/'), prefix = slash < 0 ? '' : name.slice(0, slash + 1);
				const dot = name.lastIndexOf('.'), split = dot > slash ? dot : name.length;
				const stem = name.slice(slash + 1, split), ext = name.slice(split), day = conflictDay(now());
				target = fitConflictPath(prefix, stem, ' (conflict ' + day + ')', ext);
				const collision = state.files[target] && state.files[target] !== id || remote.has(target) && remote.get(target).hash !== id;
				if (collision) target = fitConflictPath(prefix, stem, ' (conflict ' + day + ' ' + id.slice(0, 12) + ')', ext);
				if (state.files[target] && state.files[target] !== id || remote.has(target) && remote.get(target).hash !== id) throw fail('taken', target);
			}
			return target;
		}
		async function copy(name, id, {publish: send = true, relocate = null} = {}) {
			const key = name + ':' + id, target = copyTarget(name, id);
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
			if (name === CARDS) return {hash: await blob(mergeCards(before ? await readBlob(before.hash) : null, await readBlob(local), await readBlob(there.hash), state.moves))};
			if (name === SETTINGS) return mergeSettingsLocal(await readBlob(local), await readBlob(there.hash));
			if (!/\.md$/i.test(name)) { await copy(name, there.hash); return {hash: local}; }
			let peerDevice = '';
			const remoteCards = remote.get(CARDS);
			if (remoteCards?.hash) {
				try {
					const parsed = cards(await readBlob(remoteCards.hash)), ownId = label || state.device;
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
				const slash = target.indexOf('/');
				for (const [note, id] of Object.entries(next.files)) if (/\.md$/i.test(note)) {
					const stored = await readBlob(id);
					let text; try { text = canonicalNote(td.decode(stored)); } catch { continue; }
					if (unsupportedNoteFormat(text)) continue;
					const matchesTarget = row => {
						if (row.unresolvedDecode) return false;
						if (resolveAssetPath(note, row.dest).path === name) return true;
						if ((row.kind === 'wikilink' || row.kind === 'embed') && !/^(?:\.{1,2})(?:[\\/]|$)/.test(row.dest)) {
							const rd = resolveAssetPath('', row.dest).path || '';
							if (rd === name) return true;
							if (rd && !rd.includes('/') && !isNoteFile(rd)) {
								if (name === 'attachments/' + rd && isAttachmentName(rd)) return true;
								if (name === 'audio/' + rd && validRecordingName(rd)) return true;
							}
						}
						return false;
					};
					const rows = scanLinks(text).filter(matchesTarget).map(row => ({...row, name}));
					if (rows.length && await sharedLink(note, id, next.base[note])) throw fail('conflict', name);
					const rewritten = renameSiblings(text, rows, new Map([[name, target]]), () => siblingHref(target.slice(0, slash), target.slice(slash + 1)));
					if (rewritten !== text) { next.files[note] = await blob(te.encode(rewritten)); delete next.merges[note]; mark(next, note); }
				}
				await guard(); next.files[name] = there.hash; next.base[name] = {...there};
			}});
			return true;
		}
		async function attempt(name, work) {
			try { await work(); } catch (error) {
				if (['crash', 'cancelled'].includes(error?.code) || reload) throw error;
				await hold(error.file || name, error.code || 'transfer');
			}
		}
		await guard(); await store.beginPoll?.();
		await guard();
		try {
			if (typeof store.area === 'function') for (const name of ['attachments', 'audio']) areas.set(name, store.area(name));
			if ([...Object.keys(state.files), ...Object.keys(state.base), ...Object.keys(state.pending)].some(settingsAsset)) ensureSettingsArea();
			await reconcileCreated({store, state: () => state, change, guard, at, readBlob, blob, noteFacts, ready, device: label || state.device});
			const listArea = async (area, target) => {
				await guard();
				const listing = await target.list();
				await guard();
				if (!Array.isArray(listing)) throw fail('listing');
				for (const row of listing) {
					if (!row || typeof row.name !== 'string') throw fail('listing');
					const name = area ? area + '/' + row.name : row.name;
					if (ignoredPath(name) || outsideSidecar(area, row.name)) continue;
					try { if (!area && row.name.includes('/') && isNoteFile(row.name)) providerPath(row.name); else plainName(row.name, {area}); }
					catch (error) { refused.set(name, error.code || 'name'); incomplete.add(area); continue; }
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
				if (!stagedPull.length || atomic()) return;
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
					const canStage = !atomic() && !got.redacted && !state.files[name] && !state.base[name] && !state.pending[name] && !state.excluded[name] && !state.holds[name] &&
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
				}, gate);
				await flushing;
			};
			const pulls = [...census].sort(([a], [b]) => Number(subArea(a)) - Number(subArea(b)) || a.localeCompare(b));
			let downloadTotal = 0, downloadBytes = 0, downloadDone = 0;
			if (activeProgress) {
				for (const [name, row] of pulls) {
					if (name === CARDS || name === SETTINGS || settingsAsset(name) || ignoredPath(name)) continue;
					const known = state.base[name];
					if (known?.rev === row.rev && known.size === row.size && (!row.id || known.id === row.id) && !state.pending[name]) continue;
					downloadTotal++;
					if (Number.isFinite(row.size) && row.size > 0) downloadBytes += row.size;
				}
			}
			const reportDownload = name => {
				if (!activeProgress || !downloadTotal || name === CARDS || name === SETTINGS || settingsAsset(name) || ignoredPath(name)) return;
				downloadDone++;
				const total = Math.max(downloadTotal, downloadDone);
				try { activeProgress({phase: 'download', done: downloadDone, total, bytes: downloadBytes, fraction: total ? downloadDone / total : 1, name}); } catch {}
			};
			await pullEntries(pulls);
			if (!areas.has(SETTINGS_AREA) && remote.get(SETTINGS)?.settingsExternal?.length && typeof store.area === 'function') {
				ensureSettingsArea();
				const beforeRefused = refused.size;
				await listArea(SETTINGS_AREA, areas.get(SETTINGS_AREA));
				if (refused.size > beforeRefused) await change(next => { next.holds = {...next.holds, ...Object.fromEntries(refused)}; next.last = 'waiting'; });
				const extraPulls = [...census].filter(([name]) => settingsAsset(name)).sort(([a], [b]) => a.localeCompare(b));
				if (extraPulls.length) await pullEntries(extraPulls);
			}
			if (atomic()) await change(next => {
				if (!next.batch) for (const [name, row] of Object.entries(next.pending)) if (row.atomic && row.kind === 'put' && next.files[name] && next.files[name] !== (row.merge?.from || row.hash) && dependenciesCurrent(next, row)) delete next.pending[name];
				if (!Object.keys(next.pending).length) { const head = store.observedHead; if (!headRevision(head)) throw fail('head'); next.head = {place, observed: head, current: head}; }
				else if (!next.head || next.head.place !== place) throw fail('head');
			});
			for (const name of Object.keys(state.pending).filter(name => !ignoredPath(name) && (subArea(name) || state.pending[name].kind === 'remove'))) await attempt(name, async () => {
				if (media(name) && state.pending[name].kind === 'remove') for (const [note, row] of remote) if (isNoteFile(note) && state.files[note] !== row.hash && state.base[note]?.hash !== row.hash && (await scanNote(note, row.hash)).links.includes(name)) throw fail('attachment', name);
				if (settingsAsset(name) && state.pending[name].kind === 'remove') {
					const sha = name.slice(SETTINGS_AREA.length + 1), remoteSettings = remote.get(SETTINGS);
					if (remoteSettings && (state.files[SETTINGS] !== remoteSettings.hash && state.base[SETTINGS]?.hash !== remoteSettings.hash) && (remoteSettings.settingsExternal || []).includes(sha)) throw fail('attachment', name);
				}
				await deliver(name);
			});
			await reconcileCaseNames({store, state: () => state, change, guard, get, at, remote, refused, incomplete, moveCards, readBlob, failed: () => reload});
			const moved = new Set(state.moves.flatMap(row => [row.from, row.to])), reborn = new Set();
			for (const [name, old] of Object.entries(state.base)) {
				if (incomplete.has('') || subArea(name) || ignoredPath(name) || state.holds[name] || moved.has(name) || remote.has(name)) continue;
				const back = await get(name);
				if (back) { if (back.hash !== old.hash) reborn.add(name); continue; }
				if (state.files[name] !== old.hash || state.pending[name]) continue;
				const matches = [...remote].filter(([other, row]) => !subArea(other) && other !== CARDS && other !== SETTINGS && !foreignCopy(other) && !state.base[other] && !state.files[other] && !moved.has(other) && row.hash === old.hash);
				if (matches.length > 1) { await hold(name, 'rename'); continue; }
				if (matches.length === 1) {
					const otherSource = Object.entries(state.base).some(([other, row]) => other !== name && !subArea(other) && !moved.has(other) && !remote.has(other) && row.hash === old.hash);
					if (otherSource) { await hold(name, 'rename'); continue; }
					const [other, row] = matches[0];
					await change(async next => { if (next.files[name] !== old.hash || next.files[other]) throw fail('changed', name); await moveCards(next, name, other); next.files[other] = old.hash; delete next.files[name]; delete next.base[name]; next.base[other] = row; });
				}
			}
			const deferred = new Set(), priorTwins = state.twins || {}, nextTwins = {}, twinHolders = new Map();
			for (const [other, kept] of Object.entries(state.base)) {
				if (!moved.has(other) && state.files[other] === kept.hash && remote.get(other)?.hash === kept.hash) {
					twinHolders.set(kept.hash, twinHolders.has(kept.hash) ? '*' : other);
				}
			}
			for (const [name, row] of remote) {
				const holder = twinHolders.get(row.hash);
				const twin = isNoteFile(name) && !foreignCopy(name) && !state.files[name] && !state.base[name] && !state.pending[name] && !moved.has(name) &&
					Boolean(holder && (holder === '*' || holder !== name));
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
			const rank = name => media(name) ? 0 : settingsAsset(name) ? ((!state.files[name] && state.base[name]) || (!remote.has(name) && state.base[name]) ? 3 : 0) : (name === CARDS || name === SETTINGS) ? 2 : 1;
			const pulledDeletes = new Set(), erasedNotes = new Set();
			if (activeProgress) {
				for (const candidate of names) {
					if (candidate === CARDS || candidate === SETTINGS || settingsAsset(candidate) || ignoredPath(candidate) || state.excluded[candidate] || state.holds[candidate]) continue;
					const lid = state.files[candidate];
					if (lid && state.base[candidate]?.hash !== lid && remote.get(candidate)?.hash !== lid) {
						uploadTotal++;
						try { uploadBytes += await blobLength(lid); } catch {}
					}
				}
			}
			const subRank = name => !remote.has(name) && state.base[name] ? 0 : 1;
			const activeNames = [...names].sort((a, b) => rank(a) - rank(b) || fold(a).localeCompare(fold(b)) || subRank(a) - subRank(b) || a.localeCompare(b))
				.filter(name => !ignoredPath(name) && !state.excluded[name] && !moved.has(name) && !state.holds[name] && !deferred.has(name));
			let firstPutFolded = null;
			const firstPut = name => {
				if (atomic() || courier() || name === CARDS || name === SETTINGS || state.pending[name] || !state.files[name] || state.base[name] || remote.has(name) || (codeFile(name) && codeAliases.length)) return false;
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
			for (let idx = 0; idx < activeNames.length; idx++) {
				const name = activeNames[idx];
				if (state.excluded[name] || state.holds[name]) continue;
				if (name !== CARDS && name !== SETTINGS && state.files[name] && settledAgreedNote(name, state.files[name])) continue;
				const directNoteUpdate = item => !atomic() && !courier() && item !== CARDS && item !== SETTINGS && /\.md$/i.test(item) &&
					!state.pending[item] && !reborn.has(item) && Boolean(state.files[item]) && Boolean(state.base[item]) &&
					Boolean(remote.get(item)) && state.base[item].hash === remote.get(item).hash && state.base[item].rev === remote.get(item).rev &&
					state.files[item] !== state.base[item].hash && !remote.get(item).redacted;
				const directNoteErase = item => !atomic() && !courier() && item !== CARDS && item !== SETTINGS && isNoteFile(item) &&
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
							const verified = [], tooLarge = [], resetUnsent = [], sendHolds = [], conflictFallbacks = [];
							await overlapped(toSend, ([item]) => sizes.get(item), async ([item, , op]) => {
								try {
									const [target, leaf] = at(item);
									const bytes = await readBlob(op.hash);
									await guard();
									if (state.excluded[item] || !equal(state.pending[item], op)) throw fail('changed', item);
									let receipt;
									try { receipt = await target.put(leaf, bytes, {ifAbsent: true, operationId: op.id}); }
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
									if (activeProgress && item !== CARDS && item !== SETTINGS && !settingsAsset(item)) {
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
							if (conflictFallbacks.length) {
								firstPutFolded = null;
								for (const item of conflictFallbacks) await attempt(item, () => deliver(item, undefined, true));
							}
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
					if (name !== CARDS) {
						const f = fold(name), isDeletedUnedited = x => Boolean(state.base[x] && !remote.has(x) && state.files[x] === state.base[x].hash && !state.pending[x]);
						if (!isDeletedUnedited(name)) for (const other of new Set([...remote.keys(), ...Object.keys(state.files), ...Object.keys(state.pending)])) {
							if (other !== name && !moved.has(other) && fold(other) === f && !isDeletedUnedited(other)) throw fail('case', name);
						}
					}
					if (name === CARDS && pulledDeletes.size) await change(async next => {
						if (!next.files[CARDS]) return;
						let value;
						try { value = cards(await readBlob(next.files[CARDS])); }
						catch (error) { if (['newer', 'unreadable'].includes(error?.code)) return; throw error; }
						const gone = [...pulledDeletes].filter(file => !next.files[file] && Object.hasOwn(value.notes, file));
						if (!gone.length) return;
						for (const file of gone) delete value.notes[file];
						next.files[CARDS] = await blob(te.encode(JSON.stringify(value)));
					});
					const local = state.files[name], old = state.base[name], there = remote.get(name);
					if (codeFile(name) && (local || old)) {
						const alias = codeAliases.find(([other, row]) => other !== name && !state.files[other] && !state.base[other] && (row.hash === local || row.hash === old?.hash));
						if (alias && await adoptCodeAlias(...alias)) return;
					}
					if (name === CARDS) {
						if (there?.cardsError) throw fail(there.cardsError, CARDS);
						if (local) cards(await readBlob(local));
						if (there) cards(await readBlob(there.hash));
					} else if (name === SETTINGS) {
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
							if ((old || name === CARDS && state.cardsRemote) && incomplete.has(subArea(name) ? name.slice(0, name.indexOf('/')) : '')) return;
							if (old || name === CARDS && state.cardsRemote) await change(next => { delete next.base[name]; if (name === CARDS) delete next.cardsRemote; }); return;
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
						if (old && !await canRestore(name, old.hash)) throw fail('delete', name);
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
						if (name === CARDS && state.cardsRemote) {
							if (incomplete.has('')) return;
							await change(next => { delete next.cardsRemote; });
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
					if (!old && name !== CARDS && name !== SETTINGS && !settingsAsset(name) && !/\.md$/i.test(name) && local !== there.hash) {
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
					if (name === CARDS && erasedNotes.size) {
						const value = cards(await readBlob(id)), gone = [...erasedNotes].filter(file => !state.files[file] && Object.hasOwn(value.notes, file));
						if (gone.length) { for (const file of gone) delete value.notes[file]; id = await blob(te.encode(JSON.stringify(value))); }
					}
					await custody(name, id);
					if (conflicts && id !== local && id !== there.hash) return publish(name, id, there, {from: local, peer: there.hash, device: label || state.device, ...(peerDevice ? {peerDevice} : {})});
					if (id !== local || conflicts) await adopt(name, id, local, null, conflicts);
					if (id !== there.hash || there.redacted) await publish(name, id, there); else await agree(name, there);
				});
			}
			for (const move of state.moves.filter(row => !ignoredPath(row.from) && !ignoredPath(row.to) && !row.native && !(store.caseInsensitive && fold(row.from) === fold(row.to)))) await attempt(move.to, async () => {
				if (state.holds[move.from] || state.holds[move.to]) throw fail('rename', move.to);
				const origin = await observeMoveSource(state, move.from, remote, get, !atomic() && typeof store.acknowledgeOutbox !== 'function');
				const local = state.files[move.to], old = state.base[move.from], source = origin.source;
				if (!local) throw fail('changed', move.to);
				if (old && (!source || source.rev !== old.rev)) throw fail('rename', move.to);
				const {hash: next, conflicts} = source ? await merged(move.to, local, source, old) : {hash: local};
				await custody(move.to, next);
				if (next !== local || conflicts) await adopt(move.to, next, local, null, conflicts);
				const destination = next !== local ? await get(move.to) : remote.get(move.to);
				if (destination && destination.hash !== next) throw fail('taken', move.to);
				if (!destination && !store.caseInsensitive && move.from !== move.to && fold(move.from) === fold(move.to) &&
					!remote.has(move.to) && await get(move.to)) throw fail('rename', move.to);
				if (!destination) await publish(move.to, next, null); else await agree(move.to, destination);
				if (source) await erase(move.from, source);
				if (!atomic() && !courier()) await change(next => finishDirectMove(next, move, origin.upload));
				else if (courier()) await change(next => { if (!next.pending[move.from] && !next.pending[move.to] && next.base[move.to]?.hash === next.files[move.to]) finishDirectMove(next, move, null); });
			});
			for (const [name, id] of Object.entries(state.files)) if (!ignoredPath(name) && /\.md$/i.test(name) && !settledAgreedNote(name, id)) await attempt(name, async () => {
				const {note} = await noteFacts(name, id);
				if (note.error) throw fail(note.error, name);
				if (note.conflicts) throw fail('conflict', name);
				await custody(name, id);
			});
			const cardsBefore = state.files[CARDS], settingsBefore = state.files[SETTINGS];
			await beforeSettled();
			if (state.files[CARDS] && state.files[CARDS] !== cardsBefore && !state.holds[CARDS] && !incomplete.has('')) {
				await attempt(CARDS, async () => {
					if (state.pending[CARDS]?.attempted) return;
					if (state.pending[CARDS]) await change(next => { if (next.pending[CARDS] && !next.pending[CARDS].attempted) delete next.pending[CARDS]; });
					const local = state.files[CARDS], old = state.base[CARDS], there = remote.get(CARDS);
					if (there?.cardsError) throw fail(there.cardsError, CARDS);
					if (local) cards(await readBlob(local));
					if (!there) { if (!old) { await custody(CARDS, local); await publish(CARDS, local, null); } }
					else {
						const {hash: id} = await merged(CARDS, local, there, old);
						await custody(CARDS, id);
						if (id !== local) await adopt(CARDS, id, local, null);
						if (id !== there.hash || there.redacted) await publish(CARDS, id, there); else await agree(CARDS, there);
					}
				});
			}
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
					Object.entries(next.files).every(([name, id]) => ignoredPath(name) || next.base[name]?.hash === id) && Object.keys(next.base).every(name => ignoredPath(name) || next.files[name]);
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
				next.excluded[name] = true; delete next.files[name]; delete next.base[name]; delete next.pending[name]; delete next.holds[name]; delete next.merges[name];
				if (next.twins) { delete next.twins[name]; if (!Object.keys(next.twins).length) delete next.twins; }
				next.moves = next.moves.filter(move => move.from !== name && move.to !== name); next.last = 'waiting';
			} });
		},
		async operations() {
			await queue;
			return Promise.all(Object.entries(state.pending).map(async ([name, row]) => {
				const slash = subArea(name) ? name.indexOf('/') : -1;
				return {operation: {id: row.id, op: row.kind, name: slash < 0 ? name : name.slice(slash + 1), area: slash < 0 ? 'notes' : name.slice(0, slash), sha256: row.hash,
					condition: row.ifAbsent ? {ifAbsent: true} : {ifRev: row.ifRev}, ...(row.dependencies ? {dependencies: structuredClone(row.dependencies)} : {})}, bytes: await readBlob(row.hash)};
			}));
		},
		async restart() { if (running) await running.catch(() => {}); await queue; await open(); return this; },
	});
}
