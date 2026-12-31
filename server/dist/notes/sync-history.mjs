// SPDX-License-Identifier: AGPL-3.0-only
import {isFilePath, filePaths, relinkFiles} from './note-files.mjs';
import {manifestName, materialize, parseManifest, versionMedia} from './history.mjs';
import {sha256} from './integrity.mjs';
import {isNoteFile, projectCard} from './model.mjs';
import {plainIgnoredName} from './plain-store.mjs';
import {readSyncStateBytes, readSyncStateFrozen, updateSyncState} from './sync-state.mjs';
import {reviveTrashed} from './trash.mjs';

export const HISTORY_PROVIDERS = Object.freeze(['cloudflare', 'github', 'icloud', 'companion', 'webdav', 's3', 'workspace', 'folder', 'dropbox', 'onedrive', 'drive']);
export const COARSE_DEVICES = Object.freeze([
	'Android phone', 'Android tablet', 'iPhone', 'iPad', 'Mac', 'Windows', 'Chromebook', 'Linux', 'Web',
]);
export const HISTORY_CAPS = Object.freeze({
	coalesceMs: 60_000,
	noteAllDays: 7,
	noteRecentMax: 16,
	noteDailyDays: 30,
	noteMaxVersions: 20,
	noteMaxBytes: 2 * 1024 * 1024,
	totalMaxFiles: 512,
	totalMaxBytes: 32 * 1024 * 1024,
	mediaMaxBytes: 4 * 1024 * 1024,
	removedDays: 30,
	removedMaxNotes: 64,
	removedMaxBytes: 16 * 1024 * 1024,
	removedUiLimit: 20,
});

const DAY = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX12 = /^[0-9a-f]{12}$/;
const SNAPSHOT_RE = /^(.+)--([0-9a-f]{12})--(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z--([0-9a-f]{12})\.md$/;
const MEDIA_LEAF_RE = /^media--([0-9a-f]{64})--([^/\\\x00-\x1f\x7f]{1,160})$/;
const TIDIED_RE = /^tidied--(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.md$/;
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const fail = (code, message) => Object.assign(new Error(message), {code});


export function coarseDeviceLabel(input) {
	if (typeof input === 'string' && COARSE_DEVICES.includes(input)) return input;
	if (input && typeof input === 'object' && typeof input.deviceLabel === 'string' && COARSE_DEVICES.includes(input.deviceLabel)) {
		return input.deviceLabel;
	}
	const hasExplicitEnv = Boolean(input && typeof input === 'object' && (
		'platformId' in input || 'platform' in input || 'userAgent' in input || 'maxTouchPoints' in input
	));
	const platformId = String(hasExplicitEnv ? (input.platformId || '') : (globalThis.RapierPlatform?.environment?.id || '')).toLowerCase();
	const nav = hasExplicitEnv ? input : globalThis.navigator;
	const ua = String(nav?.userAgent || '');
	const platform = String(nav?.userAgentData?.platform || nav?.platform || '');
	const touch = Number(nav?.maxTouchPoints ?? 0);

	if (platformId === 'windows') return 'Windows';
	if (platformId === 'android' || /android/i.test(ua) || /android/i.test(platform)) {
		if (/tablet/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return 'Android tablet';
		return 'Android phone';
	}
	if (/ipad/i.test(ua) || /ipad/i.test(platform) || (/mac/i.test(platform || ua) && touch > 1)) return 'iPad';
	if (/iphone|ipod/i.test(ua) || /iphone|ipod/i.test(platform)) return 'iPhone';
	if (/cros/i.test(ua) || /cros|chrome os/i.test(platform)) return 'Chromebook';
	if (/win/i.test(platform) || /windows/i.test(ua)) return 'Windows';
	if (/mac/i.test(platform) || /macintosh|mac os x/i.test(ua)) return 'Mac';
	if (/linux|x11/i.test(platform) || /linux|x11/i.test(ua)) return 'Linux';
	if (!hasExplicitEnv && typeof globalThis.process?.platform === 'string') {
		const p = globalThis.process.platform;
		if (p === 'darwin') return 'Mac';
		if (p === 'win32') return 'Windows';
		if (p === 'android') return 'Android phone';
		if (p === 'linux') return 'Linux';
	}
	return 'Web';
}

function cleanDeviceField(value) {
	if (typeof value !== 'string') return '';
	const trimmed = value.trim();
	if (COARSE_DEVICES.includes(trimmed)) return trimmed;
	if (!trimmed || trimmed.length > 48 || /[\x00-\x1f\x7f;]/.test(trimmed)) return '';
	if (/chrome|safari|firefox|edge|edg\/|opr\/|on this device/i.test(trimmed)) return '';
	if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(trimmed)) return '';
	return trimmed;
}

function truncateUtf8(text, maxBytes) {
	let out = '', used = 0;
	for (const ch of text) {
		const len = te.encode(ch).byteLength;
		if (used + len > maxBytes) break;
		out += ch;
		used += len;
	}
	return out;
}

function safeStem(file, maxBytes = 80) {
	const base = String(file || '').replace(/\.(?:md|markdown)$/i, '');
	const cleaned = base
		.normalize('NFC')
		.replace(/[<>:"|?*\\\x00-\x1f\x7f-\x9f/]+/g, '-')
		.replace(/\s+/g, '-')
		.replace(/--+/g, '-')
		.replace(/^[.\- ]+|[.\- ]+$/g, '');
	const cut = truncateUtf8(cleaned, maxBytes).replace(/^[.\- ]+|[.\- ]+$/g, '').replace(/--+/g, '-');
	return cut || 'note';
}

function safeMediaLeaf(name, maxBytes = 120) {
	const raw = String(name || '');
	const extMatch = /(\.[A-Za-z0-9]{1,16})$/.exec(raw);
	const ext = extMatch ? extMatch[1] : '';
	const stemPart = ext ? raw.slice(0, -ext.length) : raw;
	const stem = safeStem(stemPart, Math.max(16, maxBytes - ext.length));
	return stem + ext;
}

function formatUtcStamp(ms) {
	if (!Number.isSafeInteger(ms) || ms < 0) throw fail('time', 'Invalid snapshot timestamp');
	return new Date(ms).toISOString().replace(/[:.]/g, '-');
}

export async function snapshotLeafName(file, at, contentSha256) {
	if (!isNoteFile(file)) throw fail('file', 'Invalid note filename');
	if (!HEX64.test(contentSha256 || '')) throw fail('hash', 'Invalid content digest');
	const fileHash12 = (await sha256(file)).slice(0, 12);
	return `${safeStem(file, 80)}--${fileHash12}--${formatUtcStamp(at)}--${contentSha256.slice(0, 12)}.md`;
}

export function parseSnapshotLeaf(leaf) {
	const m = SNAPSHOT_RE.exec(String(leaf || ''));
	if (!m) return null;
	const at = Date.parse(`${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`);
	if (!Number.isFinite(at) || !HEX12.test(m[2]) || !HEX12.test(m[8])) return null;
	return {stem: m[1], fileHash12: m[2], at, contentHash12: m[8]};
}

export const tidiedLeafName = at => `tidied--${formatUtcStamp(at)}.md`;
export function parseTidiedLeaf(leaf) {
	const m = TIDIED_RE.exec(String(leaf || '')), at = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
	return Number.isFinite(at) ? at : null;
}

export function mediaLeafName(mediaSha256, leaf) {
	if (!HEX64.test(mediaSha256 || '')) throw fail('hash', 'Invalid media digest');
	return `media--${mediaSha256}--${safeMediaLeaf(leaf, 120)}`;
}

export function parseMediaLeaf(leaf) {
	const m = MEDIA_LEAF_RE.exec(String(leaf || ''));
	if (!m) return null;
	return {sha256: m[1], leaf: m[2]};
}

function normalizeMediaBindings(media) {
	if (!Array.isArray(media)) return [];
	const out = [], seen = new Set();
	for (const row of media) {
		if (!row || typeof row !== 'object' || !isFilePath(row.path) || !HEX64.test(row.sha256 || '')) continue;
		if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || seen.has(row.path)) continue;
		seen.add(row.path);
		out.push({path: row.path, sha256: row.sha256, bytes: row.bytes});
	}
	return out;
}

function concatHeaderAndBody(kind, headerObj, bodyBytes) {
	const safeJson = JSON.stringify(headerObj).replace(/-->/g, '--\\u003e');
	const headBytes = te.encode(`<!-- rapier-${kind} ${safeJson} -->\n`);
	const out = new Uint8Array(headBytes.byteLength + bodyBytes.byteLength);
	out.set(headBytes, 0);
	out.set(bodyBytes, headBytes.byteLength);
	return out;
}

export async function formatHistorySnapshot({file, at, device = '', reason = 'save', bytes, media = []}) {
	if (!isNoteFile(file)) throw fail('file', 'Invalid note filename');
	if (!(bytes instanceof Uint8Array)) throw fail('bytes', 'Snapshot body must be Uint8Array');
	if (!Number.isSafeInteger(at) || at < 0) throw fail('time', 'Invalid snapshot timestamp');
	const digest = await sha256(bytes);
	const cleanDev = cleanDeviceField(device);
	const meta = {
		v: 1,
		file,
		at,
		...(cleanDev ? {device: cleanDev} : {}),
		reason: typeof reason === 'string' && reason ? reason : 'save',
		bytes: bytes.byteLength,
		sha256: digest,
		media: normalizeMediaBindings(media),
	};
	return concatHeaderAndBody('history', meta, bytes);
}

export async function formatRemovedSnapshot({file, title = '', at, device = '', bytes, media = []}) {
	if (!isNoteFile(file)) throw fail('file', 'Invalid note filename');
	if (!(bytes instanceof Uint8Array)) throw fail('bytes', 'Snapshot body must be Uint8Array');
	if (!Number.isSafeInteger(at) || at < 0) throw fail('time', 'Invalid snapshot timestamp');
	const text = td.decode(bytes);
	const resolvedTitle = typeof title === 'string' && title.trim() ? title.trim() : projectCard(file, text).title;
	const digest = await sha256(bytes);
	const cleanDev = cleanDeviceField(device);
	const meta = {
		v: 1,
		file,
		title: resolvedTitle,
		at,
		...(cleanDev ? {device: cleanDev} : {}),
		bytes: bytes.byteLength,
		sha256: digest,
		media: normalizeMediaBindings(media),
	};
	return concatHeaderAndBody('removed', meta, bytes);
}

async function parseSnapshotKind(rawBytes, expectedKind) {
	if (!(rawBytes instanceof Uint8Array)) throw fail('corrupt', 'Snapshot must be bytes');
	let nl = -1;
	const maxHead = Math.min(rawBytes.byteLength, 32 * 1024);
	for (let i = 0; i < maxHead; i++) {
		if (rawBytes[i] === 0x0a) { nl = i; break; }
	}
	if (nl < 0) throw fail('corrupt', 'Snapshot header newline missing');
	const headerLine = td.decode(rawBytes.subarray(0, nl));
	const prefix = `<!-- rapier-${expectedKind} `, suffix = ' -->';
	if (!headerLine.startsWith(prefix) || !headerLine.endsWith(suffix)) throw fail('corrupt', 'Invalid snapshot header');
	let meta;
	try { meta = JSON.parse(headerLine.slice(prefix.length, -suffix.length)); }
	catch { throw fail('corrupt', 'Unreadable snapshot JSON header'); }
	if (!meta || meta.v !== 1 || !isNoteFile(meta.file) || !Number.isSafeInteger(meta.at) || meta.at < 0 ||
		!Number.isSafeInteger(meta.bytes) || meta.bytes < 0 || !HEX64.test(meta.sha256 || '')) {
		throw fail('corrupt', 'Invalid snapshot metadata');
	}
	const body = rawBytes.subarray(nl + 1);
	if (body.byteLength !== meta.bytes || await sha256(body) !== meta.sha256) {
		throw fail('integrity', 'Snapshot bytes failed SHA-256 verification');
	}
	const text = td.decode(body);
	return {
		file: meta.file,
		title: typeof meta.title === 'string' && meta.title ? meta.title : projectCard(meta.file, text).title,
		at: meta.at,
		device: cleanDeviceField(meta.device),
		reason: typeof meta.reason === 'string' && meta.reason ? meta.reason : 'save',
		bytes: body.slice(),
		size: meta.bytes,
		sha256: meta.sha256,
		text,
		media: normalizeMediaBindings(meta.media),
	};
}

export function parseHistorySnapshot(rawBytes) { return parseSnapshotKind(rawBytes, 'history'); }
export function parseRemovedSnapshot(rawBytes) { return parseSnapshotKind(rawBytes, 'removed'); }

export function coalesceVersions(versions) {
	if (!Array.isArray(versions) || versions.length <= 1) return Array.isArray(versions) ? versions.slice() : [];
	const sorted = versions.slice().sort((a, b) => a.time - b.time || (a.id ?? 0) - (b.id ?? 0));
	const out = [sorted[0]];
	let bucket = null;
	for (let i = 1; i < sorted.length; i++) {
		const v = sorted[i];
		const prev = out[out.length - 1];
		if (v.hash && prev.hash === v.hash) continue;
		const reason = v.reason || 'save';
		const dev = v.device || '';
		if (bucket && reason === 'save' && dev === bucket.device && v.time - bucket.start < HISTORY_CAPS.coalesceMs) {
			out[out.length - 1] = v;
		} else {
			out.push(v);
			bucket = reason === 'save' ? {start: v.time, device: dev} : null;
		}
	}
	return out;
}

export function selectNoteVersions(versions, now = Date.now()) {
	const coalesced = coalesceVersions(versions);
	const minTime = now - HISTORY_CAPS.noteDailyDays * DAY;
	const recentCutoff = now - HISTORY_CAPS.noteAllDays * DAY;
	const withinWindow = coalesced.filter(v => v.time >= minTime);
	const recent = withinWindow.filter(v => v.time >= recentCutoff).slice(-HISTORY_CAPS.noteRecentMax);
	const byDay = new Map();
	for (const v of withinWindow) {
		if (v.time < recentCutoff) {
			const day = new Date(v.time).toISOString().slice(0, 10);
			byDay.set(day, v);
		}
	}
	const combined = [...byDay.values(), ...recent].sort((a, b) => a.time - b.time || (a.id ?? 0) - (b.id ?? 0));
	const cappedCount = combined.slice(-HISTORY_CAPS.noteMaxVersions);
	const chosen = [];
	let totalBytes = 0;
	for (let i = cappedCount.length - 1; i >= 0; i--) {
		const item = cappedCount[i];
		const sz = Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : 0;
		if (chosen.length > 0 && totalBytes + sz > HISTORY_CAPS.noteMaxBytes) continue;
		if (sz > HISTORY_CAPS.noteMaxBytes) continue;
		chosen.push(item);
		totalBytes += sz;
	}
	return chosen.reverse();
}

async function allowedBy(privacy, name) {
	if (!privacy || typeof privacy.allows !== 'function') return true;
	const check = privacy.allows(name);
	return typeof check === 'boolean' ? check : await check;
}

async function findLocalMediaBytes(folder, path, expectedSha256) {
	const direct = await folder.store.read(path);
	if (direct instanceof Uint8Array && (!expectedSha256 || await sha256(direct) === expectedSha256)) {
		const hash = expectedSha256 || await sha256(direct);
		return {bytes: direct, sha256: hash};
	}
	if (expectedSha256) {
		const blob = await folder.store.read('history/blobs/' + expectedSha256);
		if (blob instanceof Uint8Array && await sha256(blob) === expectedSha256) {
			return {bytes: blob, sha256: expectedSha256};
		}
		const dir = path.slice(0, path.lastIndexOf('/')), ext = /\.[a-z0-9]{1,24}$/i.exec(path)?.[0] || '';
		const syncCopy = `${dir}/sync-${expectedSha256}${ext}`;
		const kept = await folder.store.read(syncCopy);
		if (kept instanceof Uint8Array && await sha256(kept) === expectedSha256) {
			return {bytes: kept, sha256: expectedSha256};
		}
	}
	return null;
}

async function collectMediaForVersion({folder, file, manifest, version, text, liveLinkedPaths, privacy, forcePin = false}) {
	const names = body => filePaths(body, file), paths = names(text);
	if (!paths.length) return {bindings: [], toPin: []};
	const expectedMap = manifest?.canonical
		? versionMedia(manifest.canonical, manifest.media, {...version, text}, names)
		: null;
	const bindings = [], toPin = [];
	for (const path of paths) {
		if (!await allowedBy(privacy, path)) continue;
		const wanted = expectedMap ? expectedMap.get(path) : null;
		if (wanted === undefined) continue;
		const found = await findLocalMediaBytes(folder, path, wanted);
		if (!found) continue;
		bindings.push({path, sha256: found.sha256, bytes: found.bytes.byteLength});
		if (found.bytes.byteLength <= HISTORY_CAPS.mediaMaxBytes) {
			const liveBytes = await folder.store.read(path);
			const liveMatches = liveBytes instanceof Uint8Array && await sha256(liveBytes) === found.sha256;
			if (forcePin || !liveLinkedPaths?.has(path) || !liveMatches) {
				toPin.push({path, leaf: path.slice(path.indexOf('/') + 1), sha256: found.sha256, bytes: found.bytes});
			}
		}
	}
	return {bindings, toPin};
}

async function safePutAbsent(area, leaf, bytes, guard) {
	await guard();
	try {
		return await area.put(leaf, bytes, {ifAbsent: true});
	} catch (error) {
		if (error?.code === 'conflict') return null;
		throw error;
	}
}

async function safeRemoveRev(area, leaf, rev, guard) {
	await guard();
	try {
		return await area.remove(leaf, {ifRev: rev});
	} catch (error) {
		if (['conflict', 'conditional'].includes(error?.code)) return false;
		throw error;
	}
}

export async function syncNoteHistory({folder, store, rawStore, record, privacy, guard, now = Date.now, deviceLabel}) {
	if (!HISTORY_PROVIDERS.includes(record?.provider) || typeof store?.area !== 'function') {
		return {supported: false, uploadedVersions: 0, uploadedMedia: 0, uploadedRemoved: 0, prunedHistory: 0, prunedRemoved: 0};
	}
	await guard();
	await rawStore?.resume?.();
	await guard();

	const resolvedDevice = coarseDeviceLabel(deviceLabel);
	const currentNow = now();
	const historyArea = store.area('.rapier/history');
	const removedArea = store.area('.rapier/removed');

	let remoteNotes, remoteHistoryList, remoteRemovedList;
	let pollBegun = false;
	try {
		if (typeof rawStore?.beginPoll === 'function') {
			await rawStore.beginPoll();
			pollBegun = true;
		}
		await guard();
		[remoteNotes, remoteHistoryList, remoteRemovedList] = await Promise.all([
			store.list(),
			historyArea.list(),
			removedArea.list(),
		]);
	} finally {
		if (pollBegun) rawStore.endPoll();
	}
	await guard();

	const remoteLiveSet = new Set(remoteNotes.map(r => r.name));
	const frozenSync = await readSyncStateFrozen(folder.store);
	const connectionId = frozenSync.plain?.connectionId || '';
	const lockedPrefixes = new Set((frozenSync.lockedFiles || []).filter(h => typeof h === 'string' && h.length >= 12).map(h => h.slice(0, 12)));
	const priorReceipts = new Set(Array.isArray(frozenSync.syncHistory?.[connectionId]?.removed) ? frozenSync.syncHistory[connectionId].removed : []);
	const nextReceipts = new Set(priorReceipts);

	const remoteHistSnaps = [], remoteMediaByHash = new Map(), marks = [];
	for (const row of remoteHistoryList) {
		const markedAt = parseTidiedLeaf(row.name);
		if (markedAt !== null) { marks.push({...row, at: markedAt}); continue; }
		const m = parseMediaLeaf(row.name);
		if (m) {
			remoteMediaByHash.set(m.sha256, {...row, ...m});
			continue;
		}
		const s = parseSnapshotLeaf(row.name);
		if (s) remoteHistSnaps.push({...row, ...s});
	}
	const remoteRemSnaps = [];
	for (const row of remoteRemovedList) {
		const s = parseSnapshotLeaf(row.name);
		if (s) remoteRemSnaps.push({...row, ...s});
	}

	let uploadedVersions = 0, uploadedMedia = 0, uploadedRemoved = 0, prunedHistory = 0, prunedRemoved = 0;

	if (lockedPrefixes.size) {
		for (const [areaObj, listRef, counterKind] of [[historyArea, remoteHistSnaps, 'h'], [removedArea, remoteRemSnaps, 'r']]) {
			for (let i = listRef.length - 1; i >= 0; i--) {
				const item = listRef[i];
				if (!lockedPrefixes.has(item.fileHash12)) continue;
				const got = await areaObj.get(item.name);
				if (!got) { listRef.splice(i, 1); continue; }
				let parsed = null;
				try { parsed = counterKind === 'h' ? await parseHistorySnapshot(got.bytes) : await parseRemovedSnapshot(got.bytes); } catch {}
				if (parsed && !await allowedBy(privacy, parsed.file)) {
					if (await safeRemoveRev(areaObj, item.name, got.rev, guard)) {
						if (counterKind === 'h') prunedHistory++; else prunedRemoved++;
						listRef.splice(i, 1);
					}
				}
			}
		}
	}

	const inFlightMedia = new Map();
	const ensurePinnedMedia = async mediaItems => {
		for (const item of mediaItems) {
			if (remoteMediaByHash.has(item.sha256)) continue;
			let pending = inFlightMedia.get(item.sha256);
			if (!pending) {
				pending = (async () => {
					const mLeaf = mediaLeafName(item.sha256, item.leaf);
					const putRes = await safePutAbsent(historyArea, mLeaf, item.bytes, guard);
					if (putRes) {
						uploadedMedia++;
						remoteMediaByHash.set(item.sha256, {name: mLeaf, rev: putRes.rev, size: item.bytes.byteLength, sha256: item.sha256, leaf: item.leaf});
					}
				})().finally(() => inFlightMedia.delete(item.sha256));
				inFlightMedia.set(item.sha256, pending);
			}
			await pending;
		}
	};

	let snapshot = await folder.read();
	await guard();
	const here = snapshot.index.historyTidied || 0, there = Math.min(currentNow, Math.max(0, ...marks.map(row => row.at))), tidied = Math.max(here, there);
	if (there > here) {
		const {list, unreadable} = await folder.historyInventory();
		await guard();
		if (!unreadable.length) { await folder.tidyHistory(list, {now: currentNow, until: there}); snapshot = await folder.read(); await guard(); }
	}
	if (tidied) {
		if (!marks.some(row => row.at === tidied)) await safePutAbsent(historyArea, tidiedLeafName(tidied), te.encode('Tidied\n'), guard);
		for (const row of marks) if (row.at < tidied) await safeRemoveRev(historyArea, row.name, row.rev, guard);
	}

	const liveContent = new Map();
	const replicateLiveNote = async ([file, entry]) => {
		if (entry.trashed || !isNoteFile(file) || plainIgnoredName(file) || !await allowedBy(privacy, file)) return;
		await guard();
		const fileHash12 = (await sha256(file)).slice(0, 12);
		const existingForNote = remoteHistSnaps.filter(r => r.fileHash12 === fileHash12);
		const existingContent12 = new Set(existingForNote.map(r => r.contentHash12));

		const liveBody = await folder.store.read(file);
		if (!(liveBody instanceof Uint8Array)) return;
		const liveText = td.decode(liveBody);
		liveContent.set(fileHash12, new Set([(await sha256(liveBody)).slice(0, 12)]));
		const liveLinkedPaths = new Set(filePaths(liveText, file));

		let manifest = null;
		const rawManifest = entry.id ? await folder.store.read('history/' + manifestName(entry.id)) : null;
		if (rawManifest) {
			try { manifest = parseManifest(rawManifest, {noteId: entry.id, now: currentNow}); } catch {}
		}

		const pullActs = new Set(
			(manifest?.canonical?.records || [])
				.filter(r => r.transaction?.operation === 'notes.sync.pull')
				.map(r => r.transaction.id)
		);

		const candidates = manifest?.versions?.length
			? manifest.versions.map(v => {
				const isPulled = Boolean(v.act && pullActs.has(v.act));
				return {
					...v,
					isPulled,
					device: v.device || (isPulled ? '' : resolvedDevice),
				};
			})
			: [{
				id: 1,
				file,
				time: entry.modified || entry.created || currentNow,
				reason: 'save',
				hash: await sha256(liveBody),
				size: liveBody.byteLength,
				device: resolvedDevice,
				isPulled: false,
			}];

		const selected = selectNoteVersions(candidates, currentNow);
		for (const v of selected) {
			await guard();
			if (v.isPulled && manifest && v.id === manifest.current) continue;

			let exactBytes = null, text = null;
			if (v.hash === await sha256(liveBody)) {
				exactBytes = liveBody;
				text = liveText;
			} else if (manifest) {
				try {
					const mat = await materialize(manifest, v.id, obj => folder.store.read('history/' + obj));
					exactBytes = mat.bytes;
					text = mat.text;
				} catch { continue; }
			}
			if (!exactBytes || text === null) continue;

			const mediaInfo = await collectMediaForVersion({
				file,
				folder,
				manifest,
				version: v,
				text,
				liveLinkedPaths,
				privacy,
			});
			await ensurePinnedMedia(mediaInfo.toPin);

			if (existingContent12.has(v.hash.slice(0, 12))) continue;
			const leaf = await snapshotLeafName(file, v.time, v.hash);
			const snapBytes = await formatHistorySnapshot({
				file,
				at: v.time,
				device: v.device,
				reason: v.reason,
				bytes: exactBytes,
				media: mediaInfo.bindings,
			});
			const putRes = await safePutAbsent(historyArea, leaf, snapBytes, guard);
			if (putRes) {
				uploadedVersions++;
				existingContent12.add(v.hash.slice(0, 12));
				remoteHistSnaps.push({
					name: leaf,
					rev: putRes.rev,
					size: snapBytes.byteLength,
					stem: safeStem(file, 80),
					fileHash12,
					at: v.time,
					contentHash12: v.hash.slice(0, 12),
				});
			}
		}
	};
	const liveNoteEntries = Object.entries(snapshot.index.notes);
	let liveNoteCursor = 0;
	await Promise.all(Array.from({length: Math.min(4, liveNoteEntries.length)}, async () => {
		while (liveNoteCursor < liveNoteEntries.length) {
			await replicateLiveNote(liveNoteEntries[liveNoteCursor++]);
		}
	}));

	const removedCutoff = currentNow - HISTORY_CAPS.removedDays * DAY;
	const publishRemovedCandidate = async ({file, entryId, at, expectedDigest, rawBytes}) => {
		if (!isNoteFile(file) || plainIgnoredName(file) || remoteLiveSet.has(file) || at < removedCutoff) return;
		if (!await allowedBy(privacy, file)) return;
		const digest = expectedDigest || (rawBytes ? await sha256(rawBytes) : null);
		if (!digest) return;
		const receiptKey = `${file}\0${digest}\0${at}`;
		if (nextReceipts.has(receiptKey)) return;

		const fileHash12 = (await sha256(file)).slice(0, 12);
		if (remoteRemSnaps.some(r => r.fileHash12 === fileHash12 && r.contentHash12 === digest.slice(0, 12))) {
			nextReceipts.add(receiptKey);
			return;
		}
		let bytes = rawBytes;
		if (!bytes) {
			const blob = await folder.store.read('history/blobs/' + digest);
			if (blob instanceof Uint8Array && await sha256(blob) === digest) bytes = blob;
		}
		if (!(bytes instanceof Uint8Array) || await sha256(bytes) !== digest) return;

		const text = td.decode(bytes);
		let manifest = null;
		if (entryId) {
			const rawM = await folder.store.read('history/' + manifestName(entryId));
			if (rawM) { try { manifest = parseManifest(rawM, {noteId: entryId, now: currentNow}); } catch {} }
		}
		const latestVer = manifest?.versions?.findLast(v => v.hash === digest) || {id: manifest?.current || 1, hash: digest, time: at};
		const mediaInfo = await collectMediaForVersion({
				file,
			folder,
			manifest,
			version: latestVer,
			text,
			liveLinkedPaths: null,
			privacy,
			forcePin: true,
		});
		await ensurePinnedMedia(mediaInfo.toPin);

		const leaf = await snapshotLeafName(file, at, digest);
		const snapBytes = await formatRemovedSnapshot({
			file,
			title: projectCard(file, text).title,
			at,
			device: latestVer.device || resolvedDevice,
			bytes,
			media: mediaInfo.bindings,
		});
		const putRes = await safePutAbsent(removedArea, leaf, snapBytes, guard);
		if (putRes) {
			uploadedRemoved++;
			remoteRemSnaps.push({
				name: leaf,
				rev: putRes.rev,
				size: snapBytes.byteLength,
				stem: safeStem(file, 80),
				fileHash12,
				at,
				contentHash12: digest.slice(0, 12),
			});
		}
		nextReceipts.add(receiptKey);
	};

	for (const [file, entry] of Object.entries(snapshot.index.notes)) {
		if (!entry?.trashed) continue;
		const body = await folder.store.read(file);
		if (!(body instanceof Uint8Array)) continue;
		await publishRemovedCandidate({
			file,
			entryId: entry.id,
			at: Number.isSafeInteger(entry.trashedAt) ? entry.trashedAt : currentNow,
			rawBytes: body,
		});
	}

	for (const [noteId, rows] of Object.entries(snapshot.index.tombstones || {})) {
		for (const row of rows || []) {
			if (!row || row.pending || row.revivedAt || !Number.isSafeInteger(row.deletedAt) || snapshot.index.notes[row.file]) continue;
			await publishRemovedCandidate({
				file: row.file,
				entryId: noteId,
				at: row.deletedAt,
				expectedDigest: row.digest,
				rawBytes: null,
			});
		}
	}

	for (let i = remoteRemSnaps.length - 1; i >= 0; i--) {
		const row = remoteRemSnaps[i];
		const matchingLive = Object.entries(snapshot.index.notes).find(([f, e]) => !e.trashed && remoteLiveSet.has(f) && e.revision === 'sha256:' + row.contentHash12);
		void matchingLive;
		for (const [liveFile, liveEntry] of Object.entries(snapshot.index.notes)) {
			if (liveEntry.trashed || !remoteLiveSet.has(liveFile)) continue;
			if (!liveEntry.revision?.startsWith('sha256:') || liveEntry.revision.slice(7, 19) !== row.contentHash12) continue;
			if ((await sha256(liveFile)).slice(0, 12) !== row.fileHash12) continue;
			if (await safeRemoveRev(removedArea, row.name, row.rev, guard)) {
				prunedRemoved++;
				remoteRemSnaps.splice(i, 1);
			}
			break;
		}
	}

	if (connectionId && nextReceipts.size !== priorReceipts.size) {
		const cappedReceipts = [...nextReceipts].slice(-256);
		await updateSyncState(folder, state => {
			if (state.plain?.connectionId !== connectionId) return null;
			return {
				...state,
				syncHistory: {
					...state.syncHistory,
					[connectionId]: {removed: cappedReceipts},
				},
			};
		}, {guard});
	}

	remoteRemSnaps.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
	const seenRemovedPair = new Set();
	let keptRemovedCount = 0, keptRemovedBytes = 0;
	for (const row of [...remoteRemSnaps]) {
		const pair = row.fileHash12 + ':' + row.contentHash12;
		const sz = Number.isSafeInteger(row.size) && row.size >= 0 ? row.size : 0;
		const expired = row.at < removedCutoff;
		const dup = seenRemovedPair.has(pair);
		const overCap = keptRemovedCount >= HISTORY_CAPS.removedMaxNotes || (keptRemovedCount > 0 && keptRemovedBytes + sz > HISTORY_CAPS.removedMaxBytes);
		if (expired || dup || overCap) {
			if (await safeRemoveRev(removedArea, row.name, row.rev, guard)) prunedRemoved++;
		} else {
			seenRemovedPair.add(pair);
			keptRemovedCount++;
			keptRemovedBytes += sz;
		}
	}

	const byNote = new Map();
	for (const row of remoteHistSnaps) {
		const list = byNote.get(row.fileHash12) || [];
		list.push(row);
		byNote.set(row.fileHash12, list);
	}
	const survivingSnaps = [];
	const histMinTime = currentNow - HISTORY_CAPS.noteDailyDays * DAY;
	const histRecentCutoff = currentNow - HISTORY_CAPS.noteAllDays * DAY;

	for (const [, rows] of byNote) {
		rows.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
		const seenContent = new Set();
		const recentRows = [], olderByDay = new Map(), toDrop = [];
		for (const row of rows) {
			if (seenContent.has(row.contentHash12) || row.at < histMinTime || row.at <= tidied && !liveContent.get(row.fileHash12)?.has(row.contentHash12)) {
				toDrop.push(row);
				continue;
			}
			seenContent.add(row.contentHash12);
			if (row.at >= histRecentCutoff) {
				if (recentRows.length < HISTORY_CAPS.noteRecentMax) recentRows.push(row);
				else toDrop.push(row);
			} else {
				const day = new Date(row.at).toISOString().slice(0, 10);
				if (!olderByDay.has(day)) olderByDay.set(day, row);
				else toDrop.push(row);
			}
		}
		const merged = [...recentRows, ...olderByDay.values()].sort((a, b) => b.at - a.at);
		let noteBytes = 0, noteKept = 0;
		for (const row of merged) {
			const sz = Number.isSafeInteger(row.size) && row.size >= 0 ? row.size : 0;
			if (noteKept >= HISTORY_CAPS.noteMaxVersions || (noteKept > 0 && noteBytes + sz > HISTORY_CAPS.noteMaxBytes)) {
				toDrop.push(row);
			} else {
				survivingSnaps.push({...row, isNewestForNote: noteKept === 0});
				noteKept++;
				noteBytes += sz;
			}
		}
		for (const drop of toDrop) {
			if (await safeRemoveRev(historyArea, drop.name, drop.rev, guard)) prunedHistory++;
		}
	}

	if (tidied > Math.max(0, ...marks.map(row => row.at)) || there > here) {
		const named = new Set();
		let whole = true;
		for (const row of survivingSnaps) {
			await guard();
			try { for (const media of (await parseHistorySnapshot((await historyArea.get(row.name)).bytes)).media) named.add(media.sha256); } catch { whole = false; break; }
		}
		if (whole) for (const [hash, row] of [...remoteMediaByHash]) if (!named.has(hash) && await safeRemoveRev(historyArea, row.name, row.rev, guard)) remoteMediaByHash.delete(hash);
	}
	const mediaRows = [...remoteMediaByHash.values()];
	let totalFiles = survivingSnaps.length + mediaRows.length;
	let totalBytes = survivingSnaps.reduce((s, r) => s + (r.size || 0), 0) + mediaRows.reduce((s, r) => s + (r.size || 0), 0);

	if (totalFiles > HISTORY_CAPS.totalMaxFiles || totalBytes > HISTORY_CAPS.totalMaxBytes) {
		const evictOrder = [
			...survivingSnaps.filter(r => !r.isNewestForNote).sort((a, b) => a.at - b.at),
			...survivingSnaps.filter(r => r.isNewestForNote).sort((a, b) => a.at - b.at),
		];
		for (const victim of evictOrder) {
			if (totalFiles <= HISTORY_CAPS.totalMaxFiles && totalBytes <= HISTORY_CAPS.totalMaxBytes) break;
			if (await safeRemoveRev(historyArea, victim.name, victim.rev, guard)) {
				prunedHistory++;
				totalFiles--;
				totalBytes -= (victim.size || 0);
			}
		}
	}

	return Object.freeze({
		supported: true,
		uploadedVersions,
		uploadedMedia,
		uploadedRemoved,
		prunedHistory,
		prunedRemoved,
		tidied: there > here,
		older: survivingSnaps.filter(row => !liveContent.get(row.fileHash12)?.has(row.contentHash12)).reduce((sum, row) => ({count: sum.count + 1, bytes: sum.bytes + (row.size || 0)}), {count: 0, bytes: 0}),
	});
}

export async function readSyncedNoteHistory({store, rawStore, record, privacy, guard, file}) {
	if (!HISTORY_PROVIDERS.includes(record?.provider) || typeof store?.area !== 'function' || !isNoteFile(file)) return [];
	if (!await allowedBy(privacy, file)) return [];
	await guard();
	await rawStore?.resume?.();
	await guard();

	const targetHash12 = (await sha256(file)).slice(0, 12);
	const historyArea = store.area('.rapier/history');
	let rows;
	let pollBegun = false;
	try {
		if (typeof rawStore?.beginPoll === 'function') {
			await rawStore.beginPoll();
			pollBegun = true;
		}
		rows = await historyArea.list();
	} finally {
		if (pollBegun) rawStore.endPoll();
	}
	await guard();

	const candidates = rows
		.map(row => {
			const parsed = parseSnapshotLeaf(row.name);
			return parsed && parsed.fileHash12 === targetHash12 ? {...row, ...parsed} : null;
		})
		.filter(Boolean)
		.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
		.slice(0, HISTORY_CAPS.noteMaxVersions);

	const out = [], seenHashes = new Set();
	for (const item of candidates) {
		await guard();
		const got = await historyArea.get(item.name);
		if (!got) continue;
		let parsed;
		try { parsed = await parseHistorySnapshot(got.bytes); } catch { continue; }
		if (parsed.file !== file || seenHashes.has(parsed.sha256)) continue;
		seenHashes.add(parsed.sha256);
		out.push(Object.freeze({
			key: item.name,
			rev: got.rev,
			file: parsed.file,
			time: parsed.at,
			device: parsed.device,
			reason: parsed.reason,
			hash: parsed.sha256,
			size: parsed.size,
			title: parsed.title,
			text: parsed.text,
			bytes: parsed.bytes,
			media: parsed.media,
		}));
	}
	return out.sort((a, b) => b.time - a.time);
}

export async function restoreSyncedHistoryMedia({folder, store, rawStore, record, privacy, guard, file = '', text, media = []}) {
	const bindings = normalizeMediaBindings(media);
	if (!bindings.length || typeof text !== 'string') return {text, restoredMedia: []};
	await guard();
	if (HISTORY_PROVIDERS.includes(record?.provider)) {
		await rawStore?.resume?.();
		await guard();
	}

	const historyArea = HISTORY_PROVIDERS.includes(record?.provider) && typeof store?.area === 'function'
		? store.area('.rapier/history')
		: null;
	let remoteHistoryList = null;
	const getRemoteHistoryMedia = async wantedSha => {
		if (!historyArea) return null;
		if (!remoteHistoryList) {
			let pollBegun = false;
			try {
				if (typeof rawStore?.beginPoll === 'function') { await rawStore.beginPoll(); pollBegun = true; }
				remoteHistoryList = await historyArea.list();
			} finally { if (pollBegun) rawStore.endPoll(); }
		}
		const match = remoteHistoryList.find(r => r.name.startsWith(`media--${wantedSha}--`));
		if (!match) return null;
		const got = await historyArea.get(match.name);
		if (!got?.bytes || await sha256(got.bytes) !== wantedSha) return null;
		return got.bytes;
	};

	const moves = new Map(), restoredMedia = [];
	for (const binding of bindings) {
		await guard();
		if (!await allowedBy(privacy, binding.path)) continue;
		const slash = binding.path.lastIndexOf('/'), dir = binding.path.slice(0, slash), leaf = binding.path.slice(slash + 1);

		const localBytes = await folder.store.read(binding.path);
		if (localBytes instanceof Uint8Array && await sha256(localBytes) === binding.sha256) {
			restoredMedia.push({path: binding.path, sha256: binding.sha256, relocated: false});
			continue;
		}

		const extension = /\.[a-z0-9]{1,24}$/i.exec(leaf)?.[0] || ''; let moved = null;
		for (const path of await folder.store.list('files')) {
			if (path === binding.path || !path.endsWith(extension) || !await allowedBy(privacy, path)) continue;
			const bytes = await folder.store.read(path);
			if (bytes instanceof Uint8Array && await sha256(bytes) === binding.sha256) { moved = path; break; }
		}
		if (moved) { moves.set(binding.path, moved); restoredMedia.push({path: moved, sha256: binding.sha256, relocated: true}); continue; }
		let verifiedBytes = (await findLocalMediaBytes(folder, binding.path, binding.sha256))?.bytes || null;
		if (!verifiedBytes && typeof store?.area === 'function') {
			try {
				const liveRemote = await store.area('files').get(binding.path);
				if (liveRemote?.bytes && await sha256(liveRemote.bytes) === binding.sha256) verifiedBytes = liveRemote.bytes;
			} catch {}
		}
		if (!verifiedBytes) verifiedBytes = await getRemoteHistoryMedia(binding.sha256);
		if (!verifiedBytes) throw fail('notes_media_replaced', `${leaf} is unavailable for this version.`);

		let path = binding.path;
		if (localBytes !== null) {
			const dot = leaf.lastIndexOf('.'), stem = dot > 0 ? leaf.slice(0, dot) : leaf, ext = dot > 0 ? leaf.slice(dot) : '';
			const taken = new Set((await folder.store.list('files')).map(name => name.toLowerCase())), base = `${dir}/${stem}-${binding.sha256.slice(0, 8)}`;
			path = base + ext;
			for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base}-${n}${ext}`;
			moves.set(binding.path, path);
		}
		await folder.createFiles([{path, bytes: verifiedBytes}], {guard});
		restoredMedia.push({path, sha256: binding.sha256, relocated: path !== binding.path});
	}

	const nextText = moves.size ? relinkFiles(text, file, moves) : text;
	return {text: nextText, restoredMedia};
}

export async function listSyncedRemovedNotes({folder, store, rawStore, record, privacy, guard, now = Date.now, limit = HISTORY_CAPS.removedUiLimit}) {
	if (!HISTORY_PROVIDERS.includes(record?.provider) || typeof store?.area !== 'function') return [];
	await guard();
	await rawStore?.resume?.();
	await guard();

	const currentNow = now();
	const cutoff = currentNow - HISTORY_CAPS.removedDays * DAY;
	const frozenSync = await readSyncStateFrozen(folder.store);
	const lockedPrefixes = new Set((frozenSync.lockedFiles || []).filter(h => typeof h === 'string' && h.length >= 12).map(h => h.slice(0, 12)));

	const removedArea = store.area('.rapier/removed');
	let rows;
	let pollBegun = false;
	try {
		if (typeof rawStore?.beginPoll === 'function') { await rawStore.beginPoll(); pollBegun = true; }
		rows = await removedArea.list();
	} finally { if (pollBegun) rawStore.endPoll(); }
	await guard();

	const localSnap = await folder.read();
	await guard();

	const candidates = rows
		.map(row => {
			const parsed = parseSnapshotLeaf(row.name);
			return parsed && parsed.at >= cutoff && !lockedPrefixes.has(parsed.fileHash12) ? {...row, ...parsed} : null;
		})
		.filter(Boolean)
		.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
		.slice(0, HISTORY_CAPS.removedMaxNotes);

	const out = [], seenPairs = new Set();
	for (const item of candidates) {
		await guard();
		const got = await removedArea.get(item.name);
		if (!got) continue;
		let parsed;
		try { parsed = await parseRemovedSnapshot(got.bytes); } catch { continue; }
		if (parsed.at < cutoff || !await allowedBy(privacy, parsed.file)) continue;
		const pair = `${parsed.file}\0${parsed.sha256}`;
		if (seenPairs.has(pair)) continue;
		seenPairs.add(pair);

		const localEntry = localSnap.index.notes[parsed.file];
		if (localEntry && !localEntry.trashed && localEntry.revision === 'sha256:' + parsed.sha256) continue;

		out.push(Object.freeze({
			source: 'removed-area',
			key: item.name,
			rev: got.rev,
			file: parsed.file,
			title: parsed.title,
			time: parsed.at,
			device: parsed.device,
			sha256: parsed.sha256,
			size: parsed.size,
			media: parsed.media,
			inLocalTrash: Boolean(localEntry?.trashed && localEntry.revision === 'sha256:' + parsed.sha256),
		}));
		if (out.length >= limit) break;
	}

	if (out.length < limit && record.provider === 'cloudflare' && typeof rawStore?.serverRemoved === 'function') {
		const serverRows = await rawStore.serverRemoved();
		await guard();
		for (const row of serverRows) {
			if (out.length >= limit) break;
			if ((row.at && row.at < cutoff) || !isNoteFile(row.file) || !await allowedBy(privacy, row.file)) continue;
			const got = await rawStore.readServerRemoved(row.retainedPath);
			await guard();
			if (!got?.bytes) continue;
			let text;
			try { text = td.decode(got.bytes); } catch { continue; }
			const digest = await sha256(got.bytes);
			const pair = `${row.file}\0${digest}`;
			if (seenPairs.has(pair)) continue;
			seenPairs.add(pair);

			const localEntry = localSnap.index.notes[row.file];
			if (localEntry && !localEntry.trashed && localEntry.revision === 'sha256:' + digest) continue;

			out.push(Object.freeze({
				source: 'cloudflare-server',
				retainedPath: row.retainedPath,
				rev: got.rev,
				file: row.file,
				title: projectCard(row.file, text).title,
				time: row.at || currentNow,
				device: '',
				sha256: digest,
				size: got.bytes.byteLength,
				media: [],
				inLocalTrash: Boolean(localEntry?.trashed && localEntry.revision === 'sha256:' + digest),
			}));
		}
	}

	return out.sort((a, b) => b.time - a.time || a.file.localeCompare(b.file)).slice(0, limit);
}

export async function restoreSyncedRemovedNote({folder, store, rawStore, record, privacy, guard, target}) {
	if (!HISTORY_PROVIDERS.includes(record?.provider) || !target || typeof target !== 'object') {
		throw fail('config', 'Choose a removed note to restore.');
	}
	await guard();
	await rawStore?.resume?.();
	await guard();

	let file, title, noteBytes, expectedSha, media = [], removeKey = null, removeRev = null;
	const removedArea = typeof store?.area === 'function' ? store.area('.rapier/removed') : null;

	if (target.key && removedArea) {
		const got = await removedArea.get(target.key);
		if (!got) throw fail('missing', 'That removed note is no longer available.');
		const parsed = await parseRemovedSnapshot(got.bytes);
		file = parsed.file;
		title = parsed.title;
		noteBytes = parsed.bytes;
		expectedSha = parsed.sha256;
		media = parsed.media;
		removeKey = target.key;
		removeRev = got.rev;
	} else if (target.retainedPath && record.provider === 'cloudflare' && typeof rawStore?.readServerRemoved === 'function') {
		const got = await rawStore.readServerRemoved(target.retainedPath);
		if (!got?.bytes) throw fail('missing', 'That removed note is no longer available.');
		file = target.file;
		if (!isNoteFile(file)) throw fail('file', 'Invalid removed note filename.');
		noteBytes = got.bytes;
		expectedSha = await sha256(noteBytes);
		if (target.sha256 && expectedSha !== target.sha256) throw fail('integrity', 'The removed note changed.');
		title = projectCard(file, td.decode(noteBytes)).title;
	} else {
		throw fail('config', 'Choose a removed note to restore.');
	}

	if (!await allowedBy(privacy, file)) throw fail('locked', file);
	if (await sha256(noteBytes) !== expectedSha) throw fail('integrity', 'Removed note failed SHA-256 verification.');

	let text = td.decode(noteBytes);
	if (media.length) {
		const restoredMedia = await restoreSyncedHistoryMedia({folder, store, rawStore, record, privacy, guard, file, text, media});
		text = restoredMedia.text;
	}

	await guard();
	const current = await folder.read();
	const existing = current.index.notes[file];
	let restoredFile = file;

	if (existing && existing.trashed) {
		const localBytes = await folder.store.read(file);
		const localSha = localBytes ? await sha256(localBytes) : null;
		if (localSha === await sha256(te.encode(text))) {
			const revived = reviveTrashed(current.index, file, localSha);
			await folder.metadata(current.index, revived, {guard});
			await folder.recordHistory({file, id: existing.id, expectedDigest: localSha, reason: 'untrash'});
		} else if (localBytes && typeof folder.receiveOverTrash === 'function') {
			await folder.readCanonical({file, id: existing.id});
			const received = await folder.receiveOverTrash({file, id: existing.id, expectedDigest: localSha, text}, {guard});
			restoredFile = received.file;
		} else {
			const dot = file.lastIndexOf('.');
			const stem = dot > 0 ? file.slice(0, dot) : file;
			const ext = dot > 0 ? file.slice(dot) : '.md';
			const created = await folder.create(text, `${stem} (restored)${ext}`, {}, undefined, {guard});
			restoredFile = created.file;
		}
	} else if (!existing) {
		const created = await folder.create(text, file, {}, undefined, {guard});
		restoredFile = created.file;
	} else {
		const finalSha = await sha256(te.encode(text));
		if (existing.revision === 'sha256:' + finalSha) {
			restoredFile = file;
		} else {
			const dot = file.lastIndexOf('.');
			const stem = dot > 0 ? file.slice(0, dot) : file;
			const ext = dot > 0 ? file.slice(dot) : '.md';
			const created = await folder.create(text, `${stem} (restored)${ext}`, {}, undefined, {guard});
			restoredFile = created.file;
		}
	}

	if (removeKey && removeRev && removedArea) {
		await safeRemoveRev(removedArea, removeKey, removeRev, guard).catch(() => {});
	}

	return Object.freeze({
		file: restoredFile,
		title: projectCard(restoredFile, text).title || title,
		sha256: await sha256(te.encode(text)),
	});
}
