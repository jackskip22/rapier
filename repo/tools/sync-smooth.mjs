// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createProviderMetadata} from '../notes/sync-provider-metadata.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {decodeSyncState, encodeSyncState} from '../notes/sync-state.mjs';
import {readReplicaJournal} from '../notes/sync-replica.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex, orderAfter} from '../notes/model.mjs';
import {markTrashed} from '../notes/trash.mjs';
import {freshCanonical, emptyManifest, appendCanonical, recordVersion} from '../notes/history.mjs';
import {classifyProviderRequest} from './sync-cost.mjs';

const REAL_SET_TIMEOUT = globalThis.setTimeout.bind(globalThis);
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout.bind(globalThis);
const REAL_SET_INTERVAL = globalThis.setInterval.bind(globalThis);
const REAL_CLEAR_INTERVAL = globalThis.clearInterval.bind(globalThis);
const REAL_SET_IMMEDIATE = globalThis.setImmediate.bind(globalThis);
const REAL_CLEAR_IMMEDIATE = globalThis.clearImmediate.bind(globalThis);
const REAL_DATE_NOW = Date.now.bind(Date);
const REAL_MATH_RANDOM = Math.random.bind(Math);

export const STORES = Object.freeze(['dropbox', 'drive', 'onedrive', 'webdav', 's3']);
export const ALL_STORES = Object.freeze(['dropbox', 'drive', 'onedrive', 'webdav', 's3', 'r2']);
export const DEFAULT_SIZES = Object.freeze([100, 2000, 10000]);
export const PROFILES = Object.freeze({
	'50ms': Object.freeze({id: '50ms', latencyMs: 50, throttle: null}),
	'300ms': Object.freeze({id: '300ms', latencyMs: 300, throttle: null}),
	'1500ms': Object.freeze({id: '1500ms', latencyMs: 1500, throttle: null}),
	throttle: Object.freeze({
		id: 'throttle',
		latencyMs: 50,
		throttle: Object.freeze({burst: 2, refillPerSec: 20, retryAfterSec: 1}),
	}),
});
export const SCENARIOS = Object.freeze([
	'first-join',
	'quiet-pass',
	'one-changed-note',
	'minute-of-typing',
	'day-offline',
]);

const R2_ACCOUNT = '0123456789abcdef0123456789abcdef';
const R2_FIXTURE = Object.freeze({
	...S3_FIXTURE,
	endpoint: `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`,
	region: 'auto',
});

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

const TRANSIENT_REASONS = new Set(['offline', 'network', 'timeout', 'rate', 'server', 'busy']);
const RAPIER_NOTES_AUTOSAVE_MS = 700;
const SYNC_QUIET_DEBOUNCE_MS = 1600;
const SYNC_IDLE_POLL_MS = 60000;

export function createPrng(seed) {
	let state = (Number(seed) >>> 0) || 0x12345678;
	return {
		nextU32() {
			state = (state + 0x6D2B79F5) >>> 0;
			let t = Math.imul(state ^ (state >>> 15), 1 | state);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return (t ^ (t >>> 14)) >>> 0;
		},
		nextFloat() {
			return this.nextU32() / 0x100000000;
		},
		nextInt(min, maxInclusive) {
			return min + (this.nextU32() % (maxInclusive - min + 1));
		},
	};
}

function makeDeterministicMediaBytes(rng, kind, byteLength) {
	const out = new Uint8Array(byteLength);
	if (kind === 'jxl') {
		out[0] = 0xff;
		out[1] = 0x0a;
	} else {
		out[0] = 0x1a;
		out[1] = 0x45;
		out[2] = 0xdf;
		out[3] = 0xa3;
	}
	let offset = 4;
	while (offset + 4 <= byteLength) {
		const word = rng.nextU32();
		out[offset] = word & 0xff;
		out[offset + 1] = (word >>> 8) & 0xff;
		out[offset + 2] = (word >>> 16) & 0xff;
		out[offset + 3] = (word >>> 24) & 0xff;
		offset += 4;
	}
	while (offset < byteLength) out[offset++] = rng.nextU32() & 0xff;
	return out;
}

const VOCAB = Object.freeze([
	'harbor', 'lantern', 'notebook', 'morning', 'schedule', 'bridge', 'garden', 'weather',
	'workshop', 'compass', 'archive', 'draft', 'measure', 'quiet', 'signal', 'river',
	'canvas', 'chapter', 'timber', 'voyage', 'granite', 'meadow', 'horizon', 'journal',
]);

function makeSentence(rng, words = 10) {
	const parts = [];
	for (let i = 0; i < words; i++) parts.push(VOCAB[rng.nextU32() % VOCAB.length]);
	parts[0] = parts[0][0].toUpperCase() + parts[0].slice(1);
	return parts.join(' ') + '.';
}

export function generateLibrarySpec(noteCount, seed = 20261205) {
	const rng = createPrng((Number(seed) ^ Math.imul(noteCount, 0x9e3779b1)) >>> 0);
	const pictureCount = Math.max(2, Math.floor(noteCount * 0.05));
	const recordingCount = Math.max(2, Math.floor(noteCount * 0.02));
	const media = [];
	const picturesByNote = new Map();
	const recordingsByNote = new Map();

	for (let i = 1; i <= pictureCount; i++) {
		const name = `pic-${String(i).padStart(5, '0')}.jxl`;
		const path = `attachments/${name}`;
		const size = rng.nextInt(4096, 12288);
		const bytes = makeDeterministicMediaBytes(rng, 'jxl', size);
		const hash = sha256Hex(bytes);
		const side = i <= Math.floor(pictureCount / 2) ? 'B' : 'A';
		const noteIdx = side === 'B'
			? ((i - 1) % Math.max(1, Math.floor(noteCount / 2))) + 1
			: Math.floor(noteCount / 2) + (((i - 1) % Math.max(1, noteCount - Math.floor(noteCount / 2))) + 1);
		media.push({area: 'attachments', name, path, bytes, hash, size, side});
		if (!picturesByNote.has(noteIdx)) picturesByNote.set(noteIdx, []);
		picturesByNote.get(noteIdx).push(path);
	}

	for (let i = 1; i <= recordingCount; i++) {
		const name = `rec-${String(i).padStart(5, '0')}.webm`;
		const path = `audio/${name}`;
		const size = rng.nextInt(8192, 24576);
		const bytes = makeDeterministicMediaBytes(rng, 'webm', size);
		const hash = sha256Hex(bytes);
		const side = i <= Math.floor(recordingCount / 2) ? 'B' : 'A';
		const noteIdx = side === 'B'
			? ((i * 3 - 1) % Math.max(1, Math.floor(noteCount / 2))) + 1
			: Math.floor(noteCount / 2) + (((i * 3 - 1) % Math.max(1, noteCount - Math.floor(noteCount / 2))) + 1);
		media.push({area: 'audio', name, path, bytes, hash, size, side});
		if (!recordingsByNote.has(noteIdx)) recordingsByNote.set(noteIdx, []);
		recordingsByNote.get(noteIdx).push(path);
	}

	const notes = [];
	const colours = ['', '', '', 'yellow', 'blue', 'green'];
	const half = Math.floor(noteCount / 2);
	let order = '';
	for (let i = 1; i <= noteCount; i++) {
		const file = `Note-${String(i).padStart(5, '0')}.md`;
		const side = i <= half ? 'B' : 'A';
		const p1 = makeSentence(rng, 12) + ' ' + makeSentence(rng, 10);
		const p2 = makeSentence(rng, 11) + ' ' + makeSentence(rng, 9);
		const links = [];
		const extraLines = [];
		for (const pic of picturesByNote.get(i) || []) {
			links.push(pic);
			extraLines.push(`![Picture ${i}](${pic})`);
		}
		for (const rec of recordingsByNote.get(i) || []) {
			links.push(rec);
			extraLines.push(`[Voice ${i}](${rec})`);
		}
		const text = `# Note ${i}\n\n${p1}\n\n${p2}${extraLines.length ? '\n\n' + extraLines.join('\n') : ''}\n`;
		const bytes = te.encode(text);
		const hash = sha256Hex(bytes);
		order = orderAfter(order);
		notes.push({
			index: i,
			file,
			side,
			text,
			bytes,
			hash,
			size: bytes.byteLength,
			links,
			pinned: i % 25 === 0,
			colour: colours[rng.nextU32() % colours.length],
			archived: i % 40 === 0,
			order,
		});
	}

	return {seed: Number(seed), noteCount, pictureCount, recordingCount, notes, media};
}

function cpuNowUs() {
	const u = process.cpuUsage();
	return u.user + u.system;
}

export function createSmoothClock({startMs = Date.UTC(2026, 11, 5, 9, 0, 0), seed = 20261205, realLatency = false} = {}) {
	const rng = createPrng(seed ^ 0x55aa55aa);
	let nowMs = startMs;
	let lastPerfMs = performance.now();
	let lastCpuUs = cpuNowUs();
	let cpuMs = 0;
	let simulatedWaitMs = 0;
	let timerSeq = 0;
	let activitySeq = 0;
	let inFlightHostOps = 0;
	let timersArmed = 0;
	let timerWakeUps = 0;
	let zeroDelayYields = 0;
	const timers = new Map();
	const immediates = new Map();
	let onTick = null;

	function syncCpu() {
		const cur = performance.now();
		const dt = Math.max(0, cur - lastPerfMs);
		lastPerfMs = cur;
		const cpuUs = cpuNowUs();
		cpuMs += Math.max(0, cpuUs - lastCpuUs) / 1000;
		lastCpuUs = cpuUs;
		nowMs += dt;
		return nowMs;
	}

	function scheduleInternal(kind, fn, delayMs, intervalMs = null) {
		syncCpu();
		activitySeq++;
		const delay = Math.max(0, Number.isFinite(Number(delayMs)) ? Number(delayMs) : 0);
		if (kind === 'app' && delay === 0 && intervalMs === null) {
			zeroDelayYields++;
			const id = ++timerSeq;
			inFlightHostOps++;
			const imm = REAL_SET_IMMEDIATE(() => {
				immediates.delete(id);
				inFlightHostOps--;
				activitySeq++;
				syncCpu();
				fn();
			});
			immediates.set(id, imm);
			return id;
		}
		if (realLatency) {
			if (kind === 'app') timersArmed++;
			if (intervalMs !== null) {
				return REAL_SET_INTERVAL(() => {
					syncCpu();
					if (kind === 'app') timerWakeUps++;
					onTick?.();
					fn();
				}, delay);
			}
			return REAL_SET_TIMEOUT(() => {
				syncCpu();
				if (kind === 'app') timerWakeUps++;
				onTick?.();
				fn();
			}, delay);
		}
		const id = ++timerSeq;
		if (kind === 'app') timersArmed++;
		timers.set(id, {
			id,
			kind,
			fn,
			dueAt: nowMs + delay,
			intervalMs,
		});
		return id;
	}

	function cancelInternal(id) {
		activitySeq++;
		if (immediates.has(id)) {
			REAL_CLEAR_IMMEDIATE(immediates.get(id));
			immediates.delete(id);
			inFlightHostOps = Math.max(0, inFlightHostOps - 1);
			return;
		}
		if (realLatency) {
			REAL_CLEAR_TIMEOUT(id);
			REAL_CLEAR_INTERVAL(id);
			return;
		}
		timers.delete(id);
	}

	function earliestTimer() {
		let best = null;
		for (const row of timers.values()) {
			if (!best || row.dueAt < best.dueAt || (row.dueAt === best.dueAt && row.id < best.id)) best = row;
		}
		return best;
	}

	return {
		now() {
			return Math.floor(syncCpu());
		},
		advanceIdle(ms) {
			syncCpu();
			if (ms > 0) {
				nowMs += ms;
				simulatedWaitMs += ms;
			}
			return Math.floor(nowMs);
		},
		setOnTick(fn) {
			onTick = fn;
		},
		networkSleep(ms, signal) {
			if (ms <= 0) return Promise.resolve();
			if (signal?.aborted) return Promise.reject(Object.assign(new Error('aborted'), {name: 'AbortError'}));
			return new Promise((resolve, reject) => {
				let timerId = null;
				const onAbort = () => {
					if (timerId !== null) cancelInternal(timerId);
					reject(Object.assign(new Error('aborted'), {name: 'AbortError'}));
				};
				signal?.addEventListener('abort', onAbort, {once: true});
				timerId = scheduleInternal('net', () => {
					signal?.removeEventListener('abort', onAbort);
					resolve();
				}, ms);
			});
		},
		appSleep(ms) {
			return new Promise(resolve => {
				scheduleInternal('app', resolve, ms);
			});
		},
		resetStats() {
			lastPerfMs = performance.now();
			lastCpuUs = cpuNowUs();
			cpuMs = 0;
			simulatedWaitMs = 0;
			timersArmed = 0;
			timerWakeUps = 0;
			zeroDelayYields = 0;
		},
		snapshot(startedAtMs) {
			syncCpu();
			return {
				nowMs: Math.floor(nowMs),
				elapsedMs: Math.max(0, Math.round(nowMs - startedAtMs)),
				cpuMs: Math.round(cpuMs),
				simulatedWaitMs: Math.round(simulatedWaitMs),
				timersArmed,
				timerWakeUps,
				zeroDelayYields,
			};
		},
		async drive(runFn, {maxCpuMs = 0, onBudgetExceeded} = {}) {
			const subtle = globalThis.crypto?.subtle;
			const origDigest = subtle?.digest?.bind(subtle);
			const origSign = subtle?.sign?.bind(subtle);
			const origImportKey = subtle?.importKey?.bind(subtle);

			const wrapSubtle = orig => orig ? function (...args) {
				activitySeq++;
				inFlightHostOps++;
				return Promise.resolve(orig(...args)).finally(() => {
					inFlightHostOps--;
					activitySeq++;
					syncCpu();
				});
			} : undefined;

			if (subtle && origDigest) subtle.digest = wrapSubtle(origDigest);
			if (subtle && origSign) subtle.sign = wrapSubtle(origSign);
			if (subtle && origImportKey) subtle.importKey = wrapSubtle(origImportKey);

			Date.now = () => Math.floor(syncCpu());
			Math.random = () => rng.nextFloat();
			globalThis.setTimeout = (fn, ms, ...args) => scheduleInternal('app', () => fn(...args), ms, null);
			globalThis.clearTimeout = id => cancelInternal(id);
			globalThis.setInterval = (fn, ms, ...args) => scheduleInternal('app', () => fn(...args), ms, Math.max(1, Number(ms) || 1));
			globalThis.clearInterval = id => cancelInternal(id);

			let done = false;
			let budgetTriggered = false;
			const startCpuPerf = performance.now();
			lastPerfMs = startCpuPerf;

			const checkBudget = () => {
				if (maxCpuMs > 0 && !budgetTriggered && (performance.now() - startCpuPerf) > maxCpuMs) {
					budgetTriggered = true;
					onBudgetExceeded?.(Math.round(performance.now() - startCpuPerf));
				}
			};

			const pump = !realLatency ? (async () => {
				while (!done) {
					const seqBefore = activitySeq;
					await new Promise(r => REAL_SET_IMMEDIATE(r));
					checkBudget();
					if (done) break;
					if (inFlightHostOps > 0 || activitySeq !== seqBefore) continue;
					await new Promise(r => REAL_SET_IMMEDIATE(r));
					checkBudget();
					if (done) break;
					if (inFlightHostOps > 0 || activitySeq !== seqBefore) continue;

					const next = earliestTimer();
					if (!next) continue;
					syncCpu();
					if (next.dueAt > nowMs) {
						const jump = next.dueAt - nowMs;
						nowMs = next.dueAt;
						simulatedWaitMs += jump;
					}
					if (next.intervalMs !== null) {
						next.dueAt = nowMs + next.intervalMs;
					} else {
						timers.delete(next.id);
					}
					if (next.kind === 'app') timerWakeUps++;
					activitySeq++;
					onTick?.();
					try { next.fn(); } catch (err) { done = true; throw err; }
				}
			})() : Promise.resolve();

			try {
				const result = await runFn();
				done = true;
				await pump;
				return result;
			} finally {
				done = true;
				timers.clear();
				for (const imm of immediates.values()) REAL_CLEAR_IMMEDIATE(imm);
				immediates.clear();
				inFlightHostOps = 0;
				Date.now = REAL_DATE_NOW;
				Math.random = REAL_MATH_RANDOM;
				globalThis.setTimeout = REAL_SET_TIMEOUT;
				globalThis.clearTimeout = REAL_CLEAR_TIMEOUT;
				globalThis.setInterval = REAL_SET_INTERVAL;
				globalThis.clearInterval = REAL_CLEAR_INTERVAL;
				if (subtle && origDigest) subtle.digest = origDigest;
				if (subtle && origSign) subtle.sign = origSign;
				if (subtle && origImportKey) subtle.importKey = origImportKey;
			}
		},
	};
}

export function createMemoryTracker() {
	globalThis.gc?.();
	const initial = process.memoryUsage();
	const baseLive = initial.heapUsed + initial.external;
	let peakRss = initial.rss;
	let peakHeap = initial.heapUsed;
	let peakLiveDelta = 0;
	let sampleCounter = 0;

	return {
		sample(force = false) {
			if (!force && (++sampleCounter & 31) !== 0) return;
			const m = process.memoryUsage();
			if (m.rss > peakRss) peakRss = m.rss;
			if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
			const delta = Math.max(0, (m.heapUsed + m.external) - baseLive);
			if (delta > peakLiveDelta) peakLiveDelta = delta;
		},
		snapshot() {
			this.sample(true);
			return {
				peakRssMiB: Number((peakRss / (1024 * 1024)).toFixed(1)),
				peakHeapMiB: Number((peakHeap / (1024 * 1024)).toFixed(1)),
				peakDeltaMiB: Number((peakLiveDelta / (1024 * 1024)).toFixed(1)),
			};
		},
	};
}

export function createStateTracer({clock, getSessionStatus}) {
	let transitions = [];
	let coreTransitions = [];
	const uploadedHashes = new Map();
	const verifiedReadbackHashes = new Map();
	const localLiveHashes = new Map();
	const dirtyUnverifiedPaths = new Set();

	let violations = {
		syncedBeforeReadback: [],
		staleSessionSyncedAfterSave: [],
		attentionWithoutPerson: [],
		subsecondFlips: [],
		unendedWaiting: [],
	};

	let lastState = null;
	let lastAt = null;
	let lastCoreState = null;

	function computeJournalStatus(journal) {
		if (!journal) return {state: 'saved', attention: []};
		const attention = Object.entries(journal.holds || {}).map(([name, reason]) => ({name, reason}));
		const waiting = (journal.refusal && !journal.head) ||
			Object.keys(journal.pending || {}).length > 0 ||
			(journal.moves || []).length > 0 ||
			Object.entries(journal.files || {}).some(([name, id]) => name !== '.DS_Store' && journal.base?.[name]?.hash !== id) ||
			Object.keys(journal.base || {}).some(name => name !== '.DS_Store' && !journal.files?.[name]);
		const state = attention.length
			? attention.every(r => ['offline', 'network', 'timeout'].includes(r.reason)) ? 'waiting' : 'attention'
			: journal.place ? (waiting ? 'waiting' : journal.last) : 'saved';
		return {state, attention};
	}

	function checkReadbackInvariant(trigger) {
		if (dirtyUnverifiedPaths.size > 0) {
			violations.syncedBeforeReadback.push({
				atMs: clock.now(),
				trigger,
				unverifiedCount: dirtyUnverifiedPaths.size,
				samplePaths: [...dirtyUnverifiedPaths].slice(0, 5),
			});
		}
	}

	function recordState(status, trigger, detail = '') {
		if (!status || !status.state) return;
		const atMs = clock.now();
		const next = status.state;
		const attention = status.attention || [];

		if (next !== lastState) {
			const prev = lastState;
			const prevAt = lastAt;
			transitions.push({
				atMs,
				from: prev,
				to: next,
				dtMs: prevAt === null ? 0 : atMs - prevAt,
				trigger,
				attention: attention.slice(0, 4),
				detail,
			});

			if (prev !== null && next === 'synced') {
				checkReadbackInvariant(trigger);
			}

			if (next === 'attention') {
				const actionable = attention.filter(row => {
					if (!row) return false;
					if (row.name === '.rapier-cards.json' && row.reason === 'unreadable') return false;
					return !TRANSIENT_REASONS.has(row.reason);
				});
				if (actionable.length === 0) {
					violations.attentionWithoutPerson.push({
						atMs,
						from: prev,
						trigger,
						attention: attention.slice(0, 5),
					});
				}
			}

			if (transitions.length >= 2) {
				const tEnterB = transitions[transitions.length - 2];
				const tExitB = transitions[transitions.length - 1];
				if (tEnterB.from !== null && tEnterB.from === tExitB.to && (tExitB.atMs - tEnterB.atMs) < 1000) {
					violations.subsecondFlips.push({
						atMs: tExitB.atMs,
						sequence: `${tEnterB.from} -> ${tEnterB.to} -> ${tExitB.to}`,
						durationMs: tExitB.atMs - tEnterB.atMs,
						enterTrigger: tEnterB.trigger,
						exitTrigger: tExitB.trigger,
					});
				}
			}

			lastState = next;
			lastAt = atMs;
		}
	}

	return {
		resetForScenario(initialStatus = null) {
			transitions = [];
			coreTransitions = [];
			violations = {
				syncedBeforeReadback: [],
				staleSessionSyncedAfterSave: [],
				attentionWithoutPerson: [],
				subsecondFlips: [],
				unendedWaiting: [],
			};
			lastState = null;
			lastAt = null;
			lastCoreState = null;
			if (initialStatus?.state) {
				lastState = initialStatus.state;
				lastAt = clock.now();
				lastCoreState = initialStatus.state;
				transitions.push({
					atMs: lastAt,
					from: null,
					to: initialStatus.state,
					dtMs: 0,
					trigger: 'scenario-start',
					attention: (initialStatus.attention || []).slice(0, 4),
					detail: '',
				});
			}
		},
		seedVerified(path, hash) {
			localLiveHashes.set(path, hash);
			verifiedReadbackHashes.set(path, hash);
			dirtyUnverifiedPaths.delete(path);
		},
		noteLocalWrite(path, bytes, {synced = false} = {}) {
			if (path === 'notes.json' || path.startsWith('.rapier-') || path.startsWith('history/')) return;
			const hash = sha256Hex(bytes);
			localLiveHashes.set(path, hash);
			if (synced || verifiedReadbackHashes.get(path) === hash) {
				dirtyUnverifiedPaths.delete(path);
			} else {
				dirtyUnverifiedPaths.add(path);
			}
			const st = getSessionStatus?.();
			if (st?.state === 'synced' && dirtyUnverifiedPaths.size > 0) {
				violations.staleSessionSyncedAfterSave.push({
					atMs: clock.now(),
					path,
					unverifiedCount: dirtyUnverifiedPaths.size,
				});
			}
			if (st) recordState(st, `local-write:${path}`);
		},
		noteLocalRemove(path) {
			if (path === 'notes.json' || path.startsWith('.rapier-') || path.startsWith('history/')) return;
			localLiveHashes.delete(path);
			dirtyUnverifiedPaths.delete(path);
		},
		noteCheckpointBytes(bytes) {
			try {
				const decoded = decodeSyncState(bytes);
				const rep = decoded?.plain?.replica;
				if (rep?.text) {
					const journal = readReplicaJournal(te.encode(rep.text));
					const jStatus = computeJournalStatus(journal);
					if (jStatus.state !== lastCoreState) {
						coreTransitions.push({atMs: clock.now(), from: lastCoreState, to: jStatus.state, seq: journal.seq});
						lastCoreState = jStatus.state;
					}
					recordState(jStatus, `checkpoint:seq-${journal.seq}`);
				}
			} catch {}
		},
		noteNetworkPut(logicalPath, bytes) {
			if (!logicalPath || logicalPath === '.rapier-sync' || logicalPath.startsWith('.rapier-plain-check')) return;
			uploadedHashes.set(logicalPath, sha256Hex(bytes));
		},
		noteNetworkGet(logicalPath, bytes, status) {
			if (!logicalPath || status !== 200 || !(bytes instanceof Uint8Array)) return;
			const h = sha256Hex(bytes);
			verifiedReadbackHashes.set(logicalPath, h);
			if (localLiveHashes.get(logicalPath) === h) {
				dirtyUnverifiedPaths.delete(logicalPath);
			}
		},
		noteNetworkRemove(logicalPath, ok) {
			if (ok && logicalPath) dirtyUnverifiedPaths.delete(logicalPath);
		},
		sample(trigger, explicitStatus = null) {
			const st = explicitStatus || getSessionStatus?.();
			if (st?.state === 'synced' && trigger.includes(':end:')) {
				checkReadbackInvariant(trigger);
			}
			if (st) recordState(st, trigger);
		},
		finishScenario(finalStatus) {
			if (finalStatus) recordState(finalStatus, 'scenario-end');
			if (lastState === 'waiting') {
				violations.unendedWaiting.push({
					atMs: clock.now(),
					lastTransition: transitions[transitions.length - 1] || null,
				});
			}
			return {
				finalState: lastState,
				transitionCount: transitions.length,
				transitions,
				coreTransitions,
				violations,
			};
		},
	};
}

function resolveDriveLogicalPath(world, fileId) {
	const row = world.stores.drive.get(fileId);
	if (!row || row.folder) return null;
	const parent = world.stores.drive.get(row.parents?.[0]);
	if (!parent) return row.name;
	if (parent.name === 'attachments' || parent.name === 'audio') return `${parent.name}/${row.name}`;
	return row.name;
}

function resolveOneDriveLogicalPath(world, parentOrItemId, childName = null) {
	if (childName) {
		const parent = world.stores.onedrive.get(parentOrItemId);
		if (parent && (parent.name === 'attachments' || parent.name === 'audio')) return `${parent.name}/${childName}`;
		return childName;
	}
	const item = world.stores.onedrive.get(parentOrItemId);
	if (!item || item.folder) return null;
	const parent = world.stores.onedrive.get(item.parent);
	if (parent && (parent.name === 'attachments' || parent.name === 'audio')) return `${parent.name}/${item.name}`;
	return item.name;
}

function logicalPathFromRequest(provider, world, url, method, initHeaders, initBody) {
	const p = url.pathname;
	if (provider === 'webdav') {
		const prefix = '/dav/Notes/';
		if (p.startsWith(prefix)) return decodeURIComponent(p.slice(prefix.length));
	} else if (provider === 's3' || provider === 'r2') {
		const prefix = `/${S3_FIXTURE.bucket}/Notes/`;
		if (p.startsWith(prefix)) return decodeURIComponent(p.slice(prefix.length));
	} else if (provider === 'dropbox') {
		try {
			const argText = url.hostname === 'content.dropboxapi.com'
				? new Headers(initHeaders).get('dropbox-api-arg')
				: typeof initBody === 'string' ? initBody : initBody ? td.decode(initBody) : null;
			if (argText) {
				const arg = JSON.parse(argText);
				let raw = String(arg.path || '');
				const mId = /^(id:[A-Za-z0-9_-]+)(\/.*)?$/.exec(raw);
				if (mId) {
					const folder = [...world.stores.dropbox.values()].find(r => r.id === mId[1]);
					if (folder) raw = folder.path + (mId[2] || '');
				}
				if (raw.toLowerCase().startsWith('/notes/')) return raw.slice(7);
			}
		} catch {}
	} else if (provider === 'drive') {
		const mGet = /^\/drive\/v[23]\/files\/([^/]+)$/.exec(p);
		if (mGet) return resolveDriveLogicalPath(world, decodeURIComponent(mGet[1]));
		const mPutV2 = /^\/upload\/drive\/v2\/files\/([^/]+)$/.exec(p);
		if (mPutV2) return resolveDriveLogicalPath(world, decodeURIComponent(mPutV2[1]));
		if (p === '/upload/drive/v3/files' && method === 'POST' && url.searchParams.get('uploadType') === 'multipart') {
			try {
				const raw = Buffer.from(initBody);
				const boundary = /boundary=([^;]+)/.exec(new Headers(initHeaders).get('content-type') || '')?.[1];
				if (boundary) {
					const prefix = Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n');
					const mid = Buffer.from('\r\n--' + boundary + '\r\n');
					const split = raw.indexOf(mid, prefix.length);
					if (split > 0) {
						const entry = JSON.parse(raw.subarray(prefix.length, split).toString('utf8'));
						const parent = world.stores.drive.get(entry.parents?.[0]);
						const name = parent && (parent.name === 'attachments' || parent.name === 'audio') ? `${parent.name}/${entry.name}` : entry.name;
						return name;
					}
				}
			} catch {}
		}
	} else if (provider === 'onedrive') {
		if (url.hostname === 'fixture.files.1drv.com' && p.startsWith('/download/')) {
			return resolveOneDriveLogicalPath(world, p.slice('/download/'.length));
		}
		const m = /^\/v1\.0\/me\/drive\/items\/([^/:]+):\/([^:/]+)(?::\/content)?$/.exec(p);
		if (m) return resolveOneDriveLogicalPath(world, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
	}
	return null;
}

export function createNetworkController({provider, world, clock, profile, mem, onNetworkEvent}) {
	let enabled = false;
	const offlinePeers = new Set();
	let stats = {list: 0, get: 0, put: 0, remove: 0, throttled429: 0, bytesOut: 0, bytesIn: 0};

	const throttleCfg = profile.throttle;
	let tokens = throttleCfg ? throttleCfg.burst : Infinity;
	let lastRefillMs = clock.now();

	function takeToken() {
		if (!throttleCfg) return true;
		const now = clock.now();
		const elapsedSec = Math.max(0, (now - lastRefillMs) / 1000);
		lastRefillMs = now;
		tokens = Math.min(throttleCfg.burst, tokens + elapsedSec * throttleCfg.refillPerSec);
		if (tokens >= 1) {
			tokens -= 1;
			return true;
		}
		return false;
	}

	function makePeerFetch(peerLabel) {
		return async (input, init = {}) => {
			const url = new URL(input);
			const method = (init.method || 'GET').toUpperCase();
			const bodyBytes = typeof init.body === 'string'
				? te.encode(init.body)
				: init.body instanceof Uint8Array ? init.body
				: init.body ? new Uint8Array(init.body) : new Uint8Array(0);

			if (!enabled) {
				const r = await world.fetch(input, init);
				world.requests.length = 0;
				return r;
			}

			mem.sample();
			if (offlinePeers.has(peerLabel)) {
				throw new TypeError('Failed to fetch (offline)');
			}

			const kind = classifyProviderRequest(provider, url, method);
			const upMs = Math.floor(profile.latencyMs / 2);
			const downMs = profile.latencyMs - upMs;

			await clock.networkSleep(upMs, init.signal);
			if (offlinePeers.has(peerLabel)) throw new TypeError('Failed to fetch (offline)');

			if (!takeToken()) {
				stats[kind]++;
				stats.throttled429++;
				stats.bytesOut += bodyBytes.byteLength;
				const errBody = provider === 's3' || provider === 'r2'
					? '<Error><Code>SlowDown</Code></Error>'
					: JSON.stringify({error: {message: 'Too Many Requests', retry_after: throttleCfg.retryAfterSec}});
				const errBytes = te.encode(errBody);
				stats.bytesIn += errBytes.byteLength;
				await clock.networkSleep(downMs, init.signal);
				return new Response(errBytes, {
					status: 429,
					headers: {
						'content-type': provider === 's3' || provider === 'r2' ? 'application/xml' : 'application/json',
						'retry-after': String(throttleCfg.retryAfterSec),
						'content-length': String(errBytes.byteLength),
					},
				});
			}

			const logicalBefore = logicalPathFromRequest(provider, world, url, method, init.headers, init.body);
			if (kind === 'put' && peerLabel === 'phone' && logicalBefore) {
				onNetworkEvent?.('put', logicalBefore, bodyBytes, 0);
			}

			const response = await world.fetch(input, init);
			world.requests.length = 0;

			const logicalAfter = logicalBefore || logicalPathFromRequest(provider, world, url, method, init.headers, init.body);
			const resBytes = new Uint8Array(await response.clone().arrayBuffer());
			await clock.networkSleep(downMs, init.signal);

			stats[kind]++;
			stats.bytesOut += bodyBytes.byteLength;
			stats.bytesIn += resBytes.byteLength;
			mem.sample();

			if (peerLabel === 'phone') {
				if (kind === 'get' && logicalAfter) {
					const isMediaContent = provider === 'drive'
						? url.searchParams.get('alt') === 'media'
						: provider === 'onedrive'
							? url.hostname === 'fixture.files.1drv.com'
							: method === 'GET' || url.pathname.endsWith('/download');
					if (isMediaContent) onNetworkEvent?.('get', logicalAfter, resBytes, response.status);
				}
				if (kind === 'remove' && logicalAfter) onNetworkEvent?.('remove', logicalAfter, null, response.status);
			}

			return response;
		};
	}

	return {
		makePeerFetch,
		setEnabled(v) {
			enabled = v;
			lastRefillMs = clock.now();
			tokens = throttleCfg ? throttleCfg.burst : Infinity;
		},
		setPeerOffline(peer, isOffline) {
			if (isOffline) offlinePeers.add(peer);
			else offlinePeers.delete(peer);
		},
		reset() {
			stats = {list: 0, get: 0, put: 0, remove: 0, throttled429: 0, bytesOut: 0, bytesIn: 0};
			lastRefillMs = clock.now();
			tokens = throttleCfg ? throttleCfg.burst : Infinity;
		},
		snapshot() {
			const total = stats.list + stats.get + stats.put + stats.remove;
			return {...stats, total, totalBytes: stats.bytesOut + stats.bytesIn};
		},
	};
}

async function issueProviderToken(provider, world) {
	if (provider === 'drive') {
		const reg = REGISTRATIONS.drive;
		const began = await beginProviderSignIn('drive', reg);
		const back = new URLSearchParams(new URL(world.consent(began.url)).hash.slice(1));
		return {provider: 'drive', tokenType: 'Bearer', accessToken: back.get('access_token')};
	}
	if (provider === 'dropbox' || provider === 'onedrive') {
		const reg = REGISTRATIONS[provider];
		const began = await beginProviderSignIn(provider, reg);
		const back = new URL(world.consent(began.url));
		return providerOAuth(provider, {fetch: world.fetch, ...reg}).exchange({
			code: back.searchParams.get('code'),
			verifier: began.verifier,
		});
	}
	return null;
}

function createDriverStore({provider, fetch, token, meta, clock, binding}) {
	if (provider === 'dropbox') {
		return {place: '/Notes', store: createDropboxPlainStore({fetch, token, folder: '/Notes', disk: meta.disk, ...(binding ? {binding} : {})})};
	}
	if (provider === 'drive') {
		return {place: 'Notes', store: createDrivePlainStore({fetch, token, folder: 'Notes', disk: meta.disk, operations: meta.operations, ...(binding ? {binding} : {})})};
	}
	if (provider === 'onedrive') {
		return {place: 'Notes', store: createOneDrivePlainStore({fetch, token, folder: 'Notes', disk: meta.disk, ...(binding ? {binding} : {})})};
	}
	if (provider === 'webdav') {
		return {
			place: 'Notes',
			store: createWebDAVPlainStore({
				fetch,
				...WEBDAV_FIXTURE,
				endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/',
				disk: meta.disk,
				authorizeEndpoint: async () => true,
				...(binding ? {binding} : {}),
			}),
		};
	}
	if (provider === 's3' || provider === 'r2') {
		const fixture = provider === 'r2' ? R2_FIXTURE : S3_FIXTURE;
		return {
			place: 'Notes',
			store: createS3PlainStore({
				fetch,
				...fixture,
				addressingStyle: 'path',
				folder: 'Notes',
				disk: meta.disk,
				clock: () => new Date(clock.now()),
				...(binding ? {binding} : {}),
			}),
		};
	}
	throw new Error('Unknown provider: ' + provider);
}

async function fastPopulateWorldStore(provider, world, store, notes, media, cardsBytes) {
	if (provider === 'drive') {
		const root = [...world.stores.drive.values()].find(r => r.folder && r.name === 'Notes' && !r.trashed);
		assert.ok(root, 'Drive Notes root folder exists');
		const attId = 'drv-seed-att';
		const audId = 'drv-seed-aud';
		world.stores.drive.set(attId, {id: attId, name: 'attachments', folder: true, parents: [root.id], appProperties: {rapierPlain: '1'}});
		world.stores.drive.set(audId, {id: audId, name: 'audio', folder: true, parents: [root.id], appProperties: {rapierPlain: '1'}});
		let seq = 1000;
		for (const m of media) {
			const id = 'drv-seed-' + (++seq);
			const parent = m.area === 'attachments' ? attId : audId;
			world.stores.drive.set(id, {id, name: m.name, parents: [parent], bytes: m.bytes.slice(), rev: 'hs' + seq.toString(36).padStart(5, '0')});
		}
		for (const n of notes) {
			const id = 'drv-seed-' + (++seq);
			world.stores.drive.set(id, {id, name: n.file, parents: [root.id], mimeType: 'text/markdown', bytes: n.bytes.slice(), rev: 'hs' + seq.toString(36).padStart(5, '0')});
		}
		if (cardsBytes) {
			const id = 'drv-seed-' + (++seq);
			world.stores.drive.set(id, {id, name: '.rapier-cards.json', parents: [root.id], mimeType: 'application/json', bytes: cardsBytes.slice(), rev: 'hs' + seq.toString(36).padStart(5, '0')});
		}
	} else if (provider === 'onedrive') {
		const root = [...world.stores.onedrive.values()].find(r => r.folder && r.name === 'Notes' && r.parent === 'app-root-fixture');
		assert.ok(root, 'OneDrive Notes root folder exists');
		const attId = 'od-seed-att';
		const audId = 'od-seed-aud';
		world.stores.onedrive.set(attId, {id: attId, name: 'attachments', folder: true, parent: root.id});
		world.stores.onedrive.set(audId, {id: audId, name: 'audio', folder: true, parent: root.id});
		let seq = 1000;
		for (const m of media) {
			const id = 'od-seed-' + (++seq);
			const parent = m.area === 'attachments' ? attId : audId;
			world.stores.onedrive.set(id, {id, name: m.name, parent, bytes: m.bytes.slice(), tag: 'ts' + seq});
		}
		for (const n of notes) {
			const id = 'od-seed-' + (++seq);
			world.stores.onedrive.set(id, {id, name: n.file, parent: root.id, bytes: n.bytes.slice(), tag: 'ts' + seq});
		}
		if (cardsBytes) {
			const id = 'od-seed-' + (++seq);
			world.stores.onedrive.set(id, {id, name: '.rapier-cards.json', parent: root.id, bytes: cardsBytes.slice(), tag: 'ts' + seq});
		}
	} else if (provider === 'dropbox') {
		world.stores.dropbox.set('/notes/attachments', {id: 'id:fd-seed-att', name: 'attachments', path: '/notes/attachments', folder: true});
		world.stores.dropbox.set('/notes/audio', {id: 'id:fd-seed-aud', name: 'audio', path: '/notes/audio', folder: true});
		let seq = 1000;
		for (const m of media) {
			const p = `/notes/${m.area}/${m.name.toLowerCase()}`;
			world.stores.dropbox.set(p, {id: 'id:fl-' + (++seq), name: m.name, path: p, bytes: m.bytes.slice(), rev: (0x200000000 + seq).toString(16)});
		}
		for (const n of notes) {
			const p = `/notes/${n.file.toLowerCase()}`;
			world.stores.dropbox.set(p, {id: 'id:fl-' + (++seq), name: n.file, path: p, bytes: n.bytes.slice(), rev: (0x200000000 + seq).toString(16)});
		}
		if (cardsBytes) {
			const p = '/notes/.rapier-cards.json';
			world.stores.dropbox.set(p, {id: 'id:fl-' + (++seq), name: '.rapier-cards.json', path: p, bytes: cardsBytes.slice(), rev: (0x200000000 + seq).toString(16)});
		}
	} else if (provider === 's3' || provider === 'r2') {
		for (const m of media) world.stores.s3.set(`Notes/${m.path}`, m.bytes.slice());
		for (const n of notes) world.stores.s3.set(`Notes/${n.file}`, n.bytes.slice());
		if (cardsBytes) world.stores.s3.set('Notes/.rapier-cards.json', cardsBytes.slice());
	} else if (provider === 'webdav') {
		const auth = 'Basic ' + Buffer.from(WEBDAV_FIXTURE.username + ':' + WEBDAV_FIXTURE.password).toString('base64');
		await world.fetch(WEBDAV_FIXTURE.endpoint + 'Notes/attachments/', {method: 'MKCOL', headers: {authorization: auth}});
		await world.fetch(WEBDAV_FIXTURE.endpoint + 'Notes/audio/', {method: 'MKCOL', headers: {authorization: auth}});
		world.requests.length = 0;
		let seq = 1000;
		for (const m of media) {
			world.stores.webdav.set(`/dav/Notes/${m.path}`, {bytes: m.bytes.slice(), etag: `"seed-${++seq}"`});
		}
		for (const n of notes) {
			world.stores.webdav.set(`/dav/Notes/${n.file}`, {bytes: n.bytes.slice(), etag: `"seed-${++seq}"`});
		}
		if (cardsBytes) {
			world.stores.webdav.set('/dav/Notes/.rapier-cards.json', {bytes: cardsBytes.slice(), etag: `"seed-${++seq}"`});
		}
	} else {
		void store;
		throw new Error('Unsupported provider: ' + provider);
	}
}

function buildCardsPayload(notes, atMs) {
	const cardNotes = {};
	for (const n of notes) {
		cardNotes[n.file] = {
			at: atMs,
			pinned: n.pinned,
			colour: n.colour,
			category: '',
			archived: n.archived,
			order: n.order,
		};
	}
	return te.encode(JSON.stringify({version: 1, notes: cardNotes, sections: {at: 0, list: []}}));
}

async function createLocalDeviceFolder({label, notes, media, clock, mem, tracer = null, includeBlobs = false, canonicalLimit = 24}) {
	const data = new Map();
	const index = emptyIndex();
	index.folderDeviceId = `${label}-device`;
	const startNow = clock.now();

	for (const m of media) {
		data.set(m.path, m.bytes.slice());
		if (includeBlobs) data.set('history/blobs/' + m.hash, m.bytes.slice());
	}

	for (let idx = 0; idx < notes.length; idx++) {
		const n = notes[idx];
		data.set(n.file, n.bytes.slice());
		if (includeBlobs) data.set('history/blobs/' + n.hash, n.bytes.slice());
		const id = `note:${n.index}`;
		const entry = {
			id,
			created: startNow,
			modified: startNow,
			order: n.order,
			pinned: n.pinned,
			colour: n.colour,
			archived: n.archived,
			revision: 'sha256:' + n.hash,
		};
		if (idx < canonicalLimit) {
			const fresh = freshCanonical(emptyManifest(id), {filename: n.file, docKind: 'markdown'});
			const source = appendCanonical(fresh, {text: n.text, author: {kind: 'human', id: label}, now: startNow});
			entry.canonicalHistory = source.ledger.sha256;
			const past = await recordVersion(source.manifest, {file: n.file, text: n.text, entry, reason: 'save', now: startNow});
			for (const row of past.writes) data.set('history/' + row.name, row.bytes);
		}
		index.notes[n.file] = entry;
	}
	data.set('notes.json', te.encode(serializeIndex(index)));

	let localIO = {reads: 0, writes: 0, lists: 0, checkpointReads: 0, checkpointWrites: 0};
	const store = {
		async read(key) {
			localIO.reads++;
			if (key === '.rapier-sync.json') localIO.checkpointReads++;
			mem.sample();
			return data.get(key)?.slice() ?? null;
		},
		async list(dir = '') {
			localIO.lists++;
			mem.sample();
			const out = [];
			const sub = dir ? dir + '/' : '';
			for (const key of data.keys()) {
				if (!dir) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(sub)) {
					const rest = key.slice(sub.length);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out;
		},
		async write(key, value) {
			localIO.writes++;
			const copy = value.slice();
			data.set(key, copy);
			if (key === '.rapier-sync.json') {
				localIO.checkpointWrites++;
				tracer?.noteCheckpointBytes(copy);
			} else {
				tracer?.noteLocalWrite(key, copy);
			}
			mem.sample();
		},
		async remove(key) {
			data.delete(key);
			tracer?.noteLocalRemove(key);
		},
		removeThumbnails: async () => {},
	};

	const folder = createFolder({store, shared: false, namespace: () => label, clock: () => clock.now()});
	return {
		label,
		folder,
		data,
		text(name) {
			const b = data.get(name);
			return b ? td.decode(b) : null;
		},
		resetLocalIO() {
			localIO = {reads: 0, writes: 0, lists: 0, checkpointReads: 0, checkpointWrites: 0};
		},
		localIOSnapshot() {
			return {...localIO};
		},
	};
}

function attachReplicaCheckpoint({deviceData, provider, place, label, binding, storePlace, notes, media, cardsBytes, cardsHash, listedNotes, listedAtt, listedAud, nowMs, tracer = null}) {
	const files = {};
	const base = {};
	const noteByName = new Map(notes.map(n => [n.file, n]));
	const mediaByPath = new Map(media.map(m => [m.path, m]));

	for (const row of listedAtt) {
		const path = 'attachments/' + row.name;
		const spec = mediaByPath.get(path);
		if (!spec) continue;
		files[path] = spec.hash;
		base[path] = {hash: spec.hash, rev: row.rev, size: row.size, ...(row.id ? {id: row.id} : {})};
		tracer?.seedVerified(path, spec.hash);
	}
	for (const row of listedAud) {
		const path = 'audio/' + row.name;
		const spec = mediaByPath.get(path);
		if (!spec) continue;
		files[path] = spec.hash;
		base[path] = {hash: spec.hash, rev: row.rev, size: row.size, ...(row.id ? {id: row.id} : {})};
		tracer?.seedVerified(path, spec.hash);
	}
	for (const row of listedNotes) {
		if (row.name === '.rapier-cards.json' && cardsBytes) {
			files['.rapier-cards.json'] = cardsHash;
			base['.rapier-cards.json'] = {hash: cardsHash, rev: row.rev, size: row.size, ...(row.id ? {id: row.id} : {})};
			deviceData.set('history/blobs/' + cardsHash, cardsBytes.slice());
			continue;
		}
		const spec = noteByName.get(row.name);
		if (!spec) continue;
		files[row.name] = spec.hash;
		base[row.name] = {
			hash: spec.hash,
			rev: row.rev,
			size: row.size,
			...(row.id ? {id: row.id} : {}),
			note: {links: spec.links, external: [], conflicts: false},
		};
		tracer?.seedVerified(row.name, spec.hash);
	}

	const journalObj = {
		version: 1,
		seq: 1,
		place: storePlace,
		device: `device-${label}-settled`,
		files,
		base,
		moves: [],
		pending: {},
		outcomes: {},
		copies: {},
		merges: {},
		excluded: {},
		holds: {},
		last: 'synced',
		syncedAt: nowMs,
	};
	const journalText = JSON.stringify(journalObj);
	const journalHash = sha256Hex(te.encode(journalText));
	const journalKey = `.rapier-sync-core/journal/${String(1).padStart(16, '0')}-${journalHash}`;

	const existingRaw = deviceData.get('.rapier-sync.json');
	const existingState = existingRaw ? decodeSyncState(existingRaw) : {};
	const nextState = {
		...existingState,
		plain: {
			provider,
			place,
			device: label,
			...(binding ? {binding} : {}),
			connectionId: `conn-${label}-${provider}`,
			syncedAt: nowMs,
			replica: {key: journalKey, text: journalText},
		},
	};
	deviceData.set('.rapier-sync.json', encodeSyncState(nextState));
}

async function syncUntilSettled(session, clock, tracer, label = 'syncNow') {
	for (let pass = 0; pass < 12; pass++) {
		tracer?.sample(`${label}:start:${pass}`);
		const res = await session.syncNow();
		tracer?.sample(`${label}:end:${pass}`, res);
		if (res.state === 'synced') return res;
		const transient = res.attention?.length > 0 && res.attention.every(r => TRANSIENT_REASONS.has(r.reason));
		const waiting = res.state === 'waiting';
		if (!transient && !waiting) return res;
		await clock.appSleep(1000);
	}
	return session.status();
}

export async function runSmoothScenario({
	provider,
	noteCount,
	profileId,
	scenario,
	seed = 20261205,
	drivePageSize = 1000,
	maxCpuMs = 90000,
	realLatency = false,
	spec: givenSpec = null,
}) {
	const profile = PROFILES[profileId];
	if (!profile) throw new Error('Unknown profile: ' + profileId);
	const runId = `${provider}/${profileId}/n=${noteCount}/${scenario}/seed=${seed}`;
	const spec = givenSpec || generateLibrarySpec(noteCount, seed);
	const clock = createSmoothClock({seed, realLatency});
	const mem = createMemoryTracker();
	const world = otherWorld({
		drivePageSize,
		...(provider === 'r2' ? {s3: R2_FIXTURE} : {}),
	});

	let activePhoneSession = null;
	const tracer = createStateTracer({
		clock,
		getSessionStatus: () => activePhoneSession?.status() ?? null,
	});
	clock.setOnTick(() => tracer.sample('timer-tick'));

	const net = createNetworkController({
		provider,
		world,
		clock,
		profile,
		mem,
		onNetworkEvent: (kind, path, bytes, status) => {
			if (kind === 'put') tracer.noteNetworkPut(path, bytes);
			else if (kind === 'get') tracer.noteNetworkGet(path, bytes, status);
			else if (kind === 'remove') tracer.noteNetworkRemove(path, status >= 200 && status < 300);
		},
	});

	const tokenA = await issueProviderToken(provider, world);
	const tokenB = await issueProviderToken(provider, world);

	let phone = null;
	let laptop = null;
	let sessionA = null;
	let sessionB = null;
	let abortedReason = null;

	try {
		if (scenario === 'first-join') {
			const notesB = spec.notes.filter(n => n.side === 'B');
			const notesA = spec.notes.filter(n => n.side === 'A');
			const mediaB = spec.media.filter(m => m.side === 'B');
			const mediaA = spec.media.filter(m => m.side === 'A');

			laptop = await createLocalDeviceFolder({label: 'laptop', notes: notesB, media: mediaB, clock, mem, includeBlobs: true});
			phone = await createLocalDeviceFolder({label: 'phone', notes: notesA, media: mediaA, clock, mem, tracer, includeBlobs: false});

			for (const n of notesA) tracer.noteLocalWrite(n.file, n.bytes);
			for (const m of mediaA) tracer.noteLocalWrite(m.path, m.bytes);

			const metaB = createProviderMetadata({folder: laptop.folder, provider});
			const drvB = createDriverStore({provider, fetch: net.makePeerFetch('laptop'), token: tokenB, meta: metaB, clock});
			const bindingB = await drvB.store.destinationIdentity({create: true});
			await drvB.store.connect();

			const cardsB = buildCardsPayload(notesB, clock.now());
			const cardsBHash = sha256Hex(cardsB);
			await fastPopulateWorldStore(provider, world, drvB.store, notesB, mediaB, cardsB);

			await drvB.store.beginPoll();
			const listedNotesB = await drvB.store.list();
			const listedAttB = await drvB.store.area('attachments').list();
			const listedAudB = await drvB.store.area('audio').list();
			await drvB.store.endPoll();

			attachReplicaCheckpoint({
				deviceData: laptop.data,
				provider,
				place: drvB.place,
				label: 'laptop',
				binding: bindingB,
				storePlace: drvB.store.place,
				notes: notesB,
				media: mediaB,
				cardsBytes: cardsB,
				cardsHash: cardsBHash,
				listedNotes: listedNotesB,
				listedAtt: listedAttB,
				listedAud: listedAudB,
				nowMs: clock.now(),
			});
			sessionB = createPlainSession({
				folder: laptop.folder,
				store: drvB.store,
				provider,
				place: drvB.place,
				device: 'laptop',
				binding: bindingB,
				now: () => clock.now(),
			});

			const metaA = createProviderMetadata({folder: phone.folder, provider});
			const drvA = createDriverStore({provider, fetch: net.makePeerFetch('phone'), token: tokenA, meta: metaA, clock});

			net.setEnabled(true);
			net.reset();
			phone.resetLocalIO();
			laptop.resetLocalIO();
			clock.resetStats();
			tracer.resetForScenario({state: 'saved', attention: []});
			const startMs = clock.now();

			await clock.drive(async () => {
				const bindingA = await drvA.store.destinationIdentity({create: false});
				await drvA.store.connect();
				sessionA = createPlainSession({
					folder: phone.folder,
					store: drvA.store,
					provider,
					place: drvA.place,
					device: 'phone',
					binding: bindingA,
					now: () => clock.now(),
				});
				activePhoneSession = sessionA;
				await sessionA.connect();
				tracer.sample('after-connect');

				await syncUntilSettled(sessionA, clock, tracer, 'first-join-A');
				await syncUntilSettled(sessionB, clock, null, 'first-join-B');
				if (sessionA.status().state !== 'synced') {
					await syncUntilSettled(sessionA, clock, tracer, 'first-join-A-followup');
				}
			}, {
				maxCpuMs,
				onBudgetExceeded: ms => {
					abortedReason = `cpu_budget_exceeded_${ms}ms`;
					void sessionA?.pause().catch(() => {});
					void sessionB?.pause().catch(() => {});
				},
			}).catch(err => {
				if (!abortedReason) throw err;
			});

			const timing = clock.snapshot(startMs);
			const traceOut = tracer.finishScenario(sessionA?.status());
			const converged = !abortedReason &&
				phone.text('Note-00001.md') === spec.notes[0].text &&
				laptop.text(`Note-${String(noteCount).padStart(5, '0')}.md`) === spec.notes[noteCount - 1].text;

			return {
				runId,
				seed: spec.seed,
				store: provider,
				profile: profileId,
				notes: noteCount,
				pictures: spec.pictureCount,
				recordings: spec.recordingCount,
				scenario,
				converged,
				aborted: abortedReason,
				timeToOtherDeviceMs: timing.elapsedMs,
				cpuMs: timing.cpuMs,
				simulatedWaitMs: timing.simulatedWaitMs,
				timerWakeUps: timing.timerWakeUps,
				zeroDelayYields: timing.zeroDelayYields,
				timersArmed: timing.timersArmed,
				...net.snapshot(),
				...mem.snapshot(),
				localPhoneIO: phone.localIOSnapshot(),
				localLaptopIO: laptop.localIOSnapshot(),
				stateTrace: traceOut,
			};
		}

		phone = await createLocalDeviceFolder({label: 'phone', notes: spec.notes, media: spec.media, clock, mem, tracer, includeBlobs: true});
		laptop = await createLocalDeviceFolder({label: 'laptop', notes: spec.notes, media: spec.media, clock, mem, includeBlobs: true});

		const metaB = createProviderMetadata({folder: laptop.folder, provider});
		const drvB = createDriverStore({provider, fetch: net.makePeerFetch('laptop'), token: tokenB, meta: metaB, clock});
		const bindingB = await drvB.store.destinationIdentity({create: true});
		await drvB.store.connect();

		const cardsAll = buildCardsPayload(spec.notes, clock.now());
		const cardsAllHash = sha256Hex(cardsAll);
		await fastPopulateWorldStore(provider, world, drvB.store, spec.notes, spec.media, cardsAll);

		await drvB.store.beginPoll();
		const listedNotesB = await drvB.store.list();
		const listedAttB = await drvB.store.area('attachments').list();
		const listedAudB = await drvB.store.area('audio').list();
		await drvB.store.endPoll();

		const metaA = createProviderMetadata({folder: phone.folder, provider});
		const drvA = createDriverStore({provider, fetch: net.makePeerFetch('phone'), token: tokenA, meta: metaA, clock});
		const bindingA = await drvA.store.destinationIdentity({create: false});
		await drvA.store.connect();

		await drvA.store.beginPoll();
		const listedNotesA = await drvA.store.list();
		const listedAttA = await drvA.store.area('attachments').list();
		const listedAudA = await drvA.store.area('audio').list();
		await drvA.store.endPoll();

		const settledAt = clock.now();
		attachReplicaCheckpoint({
			deviceData: laptop.data,
			provider,
			place: drvB.place,
			label: 'laptop',
			binding: bindingB,
			storePlace: drvB.store.place,
			notes: spec.notes,
			media: spec.media,
			cardsBytes: cardsAll,
			cardsHash: cardsAllHash,
			listedNotes: listedNotesB,
			listedAtt: listedAttB,
			listedAud: listedAudB,
			nowMs: settledAt,
		});
		attachReplicaCheckpoint({
			deviceData: phone.data,
			provider,
			place: drvA.place,
			label: 'phone',
			binding: bindingA,
			storePlace: drvA.store.place,
			notes: spec.notes,
			media: spec.media,
			cardsBytes: cardsAll,
			cardsHash: cardsAllHash,
			listedNotes: listedNotesA,
			listedAtt: listedAttA,
			listedAud: listedAudA,
			nowMs: settledAt,
			tracer,
		});

		sessionA = createPlainSession({
			folder: phone.folder,
			store: drvA.store,
			provider,
			place: drvA.place,
			device: 'phone',
			binding: bindingA,
			now: () => clock.now(),
		});
		sessionB = createPlainSession({
			folder: laptop.folder,
			store: drvB.store,
			provider,
			place: drvB.place,
			device: 'laptop',
			binding: bindingB,
			now: () => clock.now(),
		});
		activePhoneSession = sessionA;

		if (scenario === 'quiet-pass') {
			await sessionA.syncNow();
			net.setEnabled(true);
			net.reset();
			phone.resetLocalIO();
			laptop.resetLocalIO();
			clock.resetStats();
			tracer.resetForScenario(sessionA.status());
			const startMs = clock.now();

			await clock.drive(async () => {
				await syncUntilSettled(sessionA, clock, tracer, 'quiet-pass');
			}, {maxCpuMs, onBudgetExceeded: ms => { abortedReason = `cpu_budget_exceeded_${ms}ms`; void sessionA.pause().catch(() => {}); }}).catch(err => {
				if (!abortedReason) throw err;
			});

			const timing = clock.snapshot(startMs);
			const traceOut = tracer.finishScenario(sessionA.status());
			return {
				runId,
				seed: spec.seed,
				store: provider,
				profile: profileId,
				notes: noteCount,
				pictures: spec.pictureCount,
				recordings: spec.recordingCount,
				scenario,
				converged: !abortedReason && sessionA.status().state === 'synced',
				aborted: abortedReason,
				timeToOtherDeviceMs: timing.elapsedMs,
				cpuMs: timing.cpuMs,
				simulatedWaitMs: timing.simulatedWaitMs,
				timerWakeUps: timing.timerWakeUps,
				zeroDelayYields: timing.zeroDelayYields,
				timersArmed: timing.timersArmed,
				...net.snapshot(),
				...mem.snapshot(),
				localPhoneIO: phone.localIOSnapshot(),
				localLaptopIO: laptop.localIOSnapshot(),
				stateTrace: traceOut,
			};
		}

		if (scenario === 'one-changed-note') {
			await sessionA.syncNow();
			await sessionB.syncNow();
			net.setEnabled(true);
			net.reset();
			phone.resetLocalIO();
			laptop.resetLocalIO();
			clock.resetStats();
			tracer.resetForScenario(sessionA.status());

			const target = 'Note-00001.md';
			const beforeText = phone.text(target);
			const updatedText = beforeText + '\nEdited one plain sentence for smooth measurement.\n';
			const noteId = `note:${spec.notes[0].index}`;
			let startAfterSaveMs = clock.now();
			let pushPullOnlyMs = 0;

			await clock.drive(async () => {
				await phone.folder.save({
					file: target,
					id: noteId,
					expectedDigest: sha256Hex(te.encode(beforeText)),
					text: updatedText,
				});
				startAfterSaveMs = clock.now();
				tracer.sample('after-local-save');

				const handoffPromise = sessionA.handoffLocal().then(r => { tracer.sample('handoff-done'); return r; });
				await clock.appSleep(SYNC_QUIET_DEBOUNCE_MS);
				await handoffPromise;
				const syncStart = clock.now();
				await syncUntilSettled(sessionA, clock, tracer, 'edit-push-A');
				await syncUntilSettled(sessionB, clock, null, 'edit-pull-B');
				pushPullOnlyMs = clock.now() - syncStart;
			}, {maxCpuMs, onBudgetExceeded: ms => { abortedReason = `cpu_budget_exceeded_${ms}ms`; void sessionA.pause().catch(() => {}); void sessionB.pause().catch(() => {}); }}).catch(err => {
				if (!abortedReason) throw err;
			});

			const endMs = clock.now();
			const timing = clock.snapshot(startAfterSaveMs);
			const traceOut = tracer.finishScenario(sessionA.status());
			const converged = !abortedReason && laptop.text(target) === updatedText;

			return {
				runId,
				seed: spec.seed,
				store: provider,
				profile: profileId,
				notes: noteCount,
				pictures: spec.pictureCount,
				recordings: spec.recordingCount,
				scenario,
				converged,
				aborted: abortedReason,
				timeToOtherDeviceMs: Math.max(0, Math.round(endMs - startAfterSaveMs)),
				pushPullOnlyMs: Math.round(pushPullOnlyMs),
				cpuMs: timing.cpuMs,
				simulatedWaitMs: timing.simulatedWaitMs,
				timerWakeUps: timing.timerWakeUps,
				zeroDelayYields: timing.zeroDelayYields,
				timersArmed: timing.timersArmed,
				...net.snapshot(),
				...mem.snapshot(),
				localPhoneIO: phone.localIOSnapshot(),
				localLaptopIO: laptop.localIOSnapshot(),
				stateTrace: traceOut,
			};
		}

		if (scenario === 'minute-of-typing') {
			await sessionA.syncNow();
			await sessionB.syncNow();
			net.setEnabled(true);
			net.reset();
			phone.resetLocalIO();
			laptop.resetLocalIO();
			clock.resetStats();
			tracer.resetForScenario(sessionA.status());

			const target = 'Note-00002.md';
			const noteId = `note:${spec.notes[1].index}`;
			let savedText = phone.text(target);
			let savedDigest = sha256Hex(te.encode(savedText));
			let editorBuffer = savedText;
			let handoffCalls = 0;
			let midMinuteSyncs = 0;
			let finalKeystrokeMs = 0;
			let finalText = savedText;

			await clock.drive(async () => {
				const tOrigin = clock.now();
				let syncing = false;
				let pendingSavedAt = null;
				let syncTimer = null;
				let typingFinished = false;
				let allUploadedResolve = null;
				const allUploaded = new Promise(r => { allUploadedResolve = r; });

				const scheduleUiSync = delay => {
					clearTimeout(syncTimer);
					syncTimer = setTimeout(async () => {
						if (syncing) {
							scheduleUiSync(10000);
							return;
						}
						syncing = true;
						pendingSavedAt = null;
						if (!typingFinished) midMinuteSyncs++;
						try {
							const res = await sessionA.syncNow();
							tracer.sample('typing-sync-end', res);
							if (res.attention?.length && res.attention.every(r => TRANSIENT_REASONS.has(r.reason))) {
								syncing = false;
								scheduleUiSync(1000);
								return;
							}
						} catch (err) {
							if (abortedReason) {
								clearTimeout(syncTimer);
								allUploadedResolve();
								return;
							}
							throw err;
						} finally {
							syncing = false;
						}
						if (abortedReason || (typingFinished && editorBuffer === savedText && phone.text(target) === finalText && sessionA.status().state === 'synced')) {
							clearTimeout(syncTimer);
							allUploadedResolve();
							return;
						}
						if (pendingSavedAt !== null) {
							const wait = Math.max(0, SYNC_QUIET_DEBOUNCE_MS - Math.max(0, clock.now() - pendingSavedAt));
							pendingSavedAt = null;
							scheduleUiSync(wait);
							return;
						}
						scheduleUiSync(SYNC_IDLE_POLL_MS);
					}, delay);
				};

				const uiChangedSaved = () => {
					handoffCalls++;
					void sessionA.handoffLocal().then(() => tracer.sample('handoff-done')).catch(() => {});
					if (syncing) {
						pendingSavedAt = clock.now();
						return;
					}
					pendingSavedAt = null;
					scheduleUiSync(SYNC_QUIET_DEBOUNCE_MS);
				};

				let saving = false;
				let autosaveTimer = null;
				const runAutosave = async () => {
					if (saving || editorBuffer === savedText) return;
					saving = true;
					const nextText = editorBuffer;
					try {
						await phone.folder.save({
							file: target,
							id: noteId,
							expectedDigest: savedDigest,
							text: nextText,
						});
						savedText = nextText;
						savedDigest = sha256Hex(te.encode(nextText));
						uiChangedSaved();
					} finally {
						saving = false;
					}
				};
				autosaveTimer = setInterval(() => { void runAutosave(); }, RAPIER_NOTES_AUTOSAVE_MS);

				let step = 0;
				while (!abortedReason && clock.now() - tOrigin < 60000) {
					const rel = clock.now() - tOrigin;
					const inPause = (rel >= 18000 && rel < 21000) || (rel >= 52000 && rel < 54000);
					if (!inPause) {
						step++;
						editorBuffer += ` word${step}`;
						if (step % 12 === 0) editorBuffer += '.\n';
					}
					const nextStepMs = Math.min(1000, 60000 - rel);
					if (nextStepMs <= 0) break;
					await clock.networkSleep(nextStepMs);
				}
				step++;
				editorBuffer += `\nFinal typed line at 60s (${step}).\n`;
				finalText = editorBuffer;
				finalKeystrokeMs = clock.now();

				while (!abortedReason && saving) await clock.networkSleep(20);
				if (!abortedReason) await runAutosave().catch(err => { if (!abortedReason) throw err; });
				clearInterval(autosaveTimer);
				typingFinished = true;

				if (abortedReason || (sessionA.status().state === 'synced' && phone.text(target) === finalText)) {
					clearTimeout(syncTimer);
				} else {
					await allUploaded;
				}
				clearTimeout(syncTimer);

				await syncUntilSettled(sessionB, clock, null, 'typing-pull-B');
			}, {maxCpuMs, onBudgetExceeded: ms => { abortedReason = `cpu_budget_exceeded_${ms}ms`; void sessionA.pause().catch(() => {}); void sessionB.pause().catch(() => {}); }}).catch(err => {
				if (!abortedReason) throw err;
			});

			const endMs = clock.now();
			const timing = clock.snapshot(finalKeystrokeMs || endMs);
			const traceOut = tracer.finishScenario(sessionA.status());
			const converged = !abortedReason && laptop.text(target) === finalText;

			return {
				runId,
				seed: spec.seed,
				store: provider,
				profile: profileId,
				notes: noteCount,
				pictures: spec.pictureCount,
				recordings: spec.recordingCount,
				scenario,
				converged,
				aborted: abortedReason,
				timeToOtherDeviceMs: Math.max(0, Math.round(endMs - finalKeystrokeMs)),
				cpuMs: timing.cpuMs,
				simulatedWaitMs: timing.simulatedWaitMs,
				timerWakeUps: timing.timerWakeUps,
				zeroDelayYields: timing.zeroDelayYields,
				timersArmed: timing.timersArmed,
				handoffCalls,
				midMinuteSyncs,
				...net.snapshot(),
				...mem.snapshot(),
				localPhoneIO: phone.localIOSnapshot(),
				localLaptopIO: laptop.localIOSnapshot(),
				stateTrace: traceOut,
			};
		}

		if (scenario === 'day-offline') {
			await sessionA.syncNow();
			await sessionB.syncNow();

			const rng = createPrng(seed ^ 0x77112233);
			const offPic = makeDeterministicMediaBytes(rng, 'jxl', 6144);
			const offRec = makeDeterministicMediaBytes(rng, 'webm', 10240);
			const peerPic = makeDeterministicMediaBytes(rng, 'jxl', 5120);
			const peerRec = makeDeterministicMediaBytes(rng, 'webm', 9216);

			const sharedNote = 'Note-00003.md';
			const sharedBaseText = laptop.text(sharedNote);
			const sharedLines = sharedBaseText.trimEnd().split('\n');
			const laptopSharedText = sharedLines.join('\n') + '\n\nLaptop evening paragraph added while phone was offline.\n';
			const phoneSharedText = sharedLines[0] + '\n\nPhone morning paragraph added offline.\n' + sharedLines.slice(1).join('\n') + '\n';

			await laptop.folder.save({
				file: sharedNote,
				id: 'note:3',
				expectedDigest: sha256Hex(te.encode(sharedBaseText)),
				text: laptopSharedText,
			});
			for (const idx of [4, 5, 6]) {
				const f = `Note-${String(idx).padStart(5, '0')}.md`;
				const old = laptop.text(f);
				await laptop.folder.save({
					file: f,
					id: `note:${idx}`,
					expectedDigest: sha256Hex(te.encode(old)),
					text: old + `\nLaptop day edit on note ${idx}.\n`,
				});
			}
			await laptop.folder.createAttachment('peer-day-pic.jxl', peerPic, {exact: true});
			await laptop.folder.createAudio('Peer-Day-2.md', '', peerRec, 'peer-day-rec.webm', {exact: true});
			await laptop.folder.create('# Peer Day 1\n\n![Peer](attachments/peer-day-pic.jxl)\n', 'Peer-Day-1.md');
			await laptop.folder.create('# Peer Day 2\n\n[Voice](audio/peer-day-rec.webm)\n', 'Peer-Day-2.md');
			await laptop.folder.create('# Peer Day 3\n\nPlain peer note.\n', 'Peer-Day-3.md');
			await laptop.folder.rename({
				file: 'Note-00015.md',
				id: 'note:15',
				expectedDigest: sha256Hex(te.encode(laptop.text('Note-00015.md'))),
				wanted: 'Note-00015-PeerMoved.md',
				linking: [],
			});
			const lIdx = (await laptop.folder.read()).index;
			await laptop.folder.metadata(lIdx, markTrashed(lIdx, 'Note-00016.md', {digest: sha256Hex(te.encode(laptop.text('Note-00016.md'))), now: clock.now()}));
			await sessionB.syncNow();

			tracer.resetForScenario(sessionA.status());
			net.setPeerOffline('phone', true);
			clock.advanceIdle(12 * 3600 * 1000);
			await phone.folder.save({
				file: sharedNote,
				id: 'note:3',
				expectedDigest: sha256Hex(te.encode(sharedBaseText)),
				text: phoneSharedText,
			});
			for (const idx of [7, 8, 11, 12]) {
				const f = `Note-${String(idx).padStart(5, '0')}.md`;
				const old = phone.text(f);
				await phone.folder.save({
					file: f,
					id: `note:${idx}`,
					expectedDigest: sha256Hex(te.encode(old)),
					text: old + `\nPhone offline edit on note ${idx}.\n`,
				});
			}
			await phone.folder.createAttachment('offline-pic.jxl', offPic, {exact: true});
			await phone.folder.createAudio('Offline-Day-2.md', '', offRec, 'offline-rec.webm', {exact: true});
			await phone.folder.create('# Offline Day 1\n\n![Off](attachments/offline-pic.jxl)\n', 'Offline-Day-1.md');
			await phone.folder.create('# Offline Day 2\n\n[OffVoice](audio/offline-rec.webm)\n', 'Offline-Day-2.md');
			await phone.folder.create('# Offline Day 3\n\nOffline note three.\n', 'Offline-Day-3.md');
			await phone.folder.rename({
				file: 'Note-00009.md',
				id: 'note:9',
				expectedDigest: sha256Hex(te.encode(phone.text('Note-00009.md'))),
				wanted: 'Note-00009-Moved.md',
				linking: [],
			});
			const pIdx = (await phone.folder.read()).index;
			await phone.folder.metadata(pIdx, markTrashed(pIdx, 'Note-00010.md', {digest: sha256Hex(te.encode(phone.text('Note-00010.md'))), now: clock.now()}));
			await sessionA.handoffLocal();
			tracer.sample('offline-handoff-done');
			clock.advanceIdle(12 * 3600 * 1000);

			net.setPeerOffline('phone', false);
			net.setEnabled(true);
			net.reset();
			phone.resetLocalIO();
			laptop.resetLocalIO();
			clock.resetStats();
			const reconnectStartMs = clock.now();

			await clock.drive(async () => {
				for (let round = 0; round < 2; round++) {
					await syncUntilSettled(sessionA, clock, tracer, `reconnect-A-${round}`);
					await syncUntilSettled(sessionB, clock, null, `reconnect-B-${round}`);
					if (
						sessionA.status().state === 'synced' &&
						sessionB.status().state === 'synced' &&
						phone.text(sharedNote) === laptop.text(sharedNote) &&
						laptop.text('Offline-Day-1.md') !== null &&
						phone.text('Peer-Day-1.md') !== null
					) {
						break;
					}
				}
			}, {maxCpuMs, onBudgetExceeded: ms => { abortedReason = `cpu_budget_exceeded_${ms}ms`; void sessionA.pause().catch(() => {}); void sessionB.pause().catch(() => {}); }}).catch(err => {
				if (!abortedReason) throw err;
			});

			const timing = clock.snapshot(reconnectStartMs);
			const traceOut = tracer.finishScenario(sessionA.status());
			const converged = !abortedReason &&
				phone.text(sharedNote) === laptop.text(sharedNote) &&
				phone.text(sharedNote)?.includes('Phone morning paragraph') === true &&
				phone.text(sharedNote)?.includes('Laptop evening paragraph') === true &&
				laptop.text('Offline-Day-1.md') === '# Offline Day 1\n\n![Off](attachments/offline-pic.jxl)\n' &&
				phone.text('Peer-Day-1.md') === '# Peer Day 1\n\n![Peer](attachments/peer-day-pic.jxl)\n' &&
				laptop.text('Note-00009-Moved.md') !== null &&
				phone.text('Note-00015-PeerMoved.md') !== null;

			return {
				runId,
				seed: spec.seed,
				store: provider,
				profile: profileId,
				notes: noteCount,
				pictures: spec.pictureCount,
				recordings: spec.recordingCount,
				scenario,
				converged,
				aborted: abortedReason,
				timeToOtherDeviceMs: timing.elapsedMs,
				cpuMs: timing.cpuMs,
				simulatedWaitMs: timing.simulatedWaitMs,
				timerWakeUps: timing.timerWakeUps,
				zeroDelayYields: timing.zeroDelayYields,
				timersArmed: timing.timersArmed,
				...net.snapshot(),
				...mem.snapshot(),
				localPhoneIO: phone.localIOSnapshot(),
				localLaptopIO: laptop.localIOSnapshot(),
				stateTrace: traceOut,
			};
		}

		throw new Error('Unknown scenario: ' + scenario);
	} finally {
		await sessionA?.pause().catch(() => {});
		await sessionB?.pause().catch(() => {});
		try { await phone?.folder.close(); } catch {}
		try { await laptop?.folder.close(); } catch {}
	}
}

export function buildMatrixCells({
	matrix = 'default',
	stores = STORES,
	sizes = DEFAULT_SIZES,
	profiles = Object.keys(PROFILES),
	scenarios = SCENARIOS,
} = {}) {
	const cells = [];
	if (matrix === 'quick') {
		const qSize = sizes[0] ?? 100;
		for (const store of stores.slice(0, 2)) {
			for (const profile of ['50ms', 'throttle'].filter(p => profiles.includes(p))) {
				for (const scenario of scenarios) cells.push({store, size: qSize, profile, scenario});
			}
		}
		return cells;
	}
	if (matrix === 'full') {
		for (const size of sizes) {
			for (const store of stores) {
				for (const profile of profiles) {
					for (const scenario of scenarios) cells.push({store, size, profile, scenario});
				}
			}
		}
		return cells;
	}
	for (const size of sizes) {
		for (const store of stores) {
			const selectedProfiles = size === 100
				? profiles
				: size === 2000
					? profiles.filter(p => p === '50ms' || p === '300ms' || ((store === 'webdav' || store === 'dropbox') && (p === '1500ms' || p === 'throttle')))
					: profiles.filter(p => p === '50ms' || (store === 'webdav' && (p === '300ms' || p === '1500ms' || p === 'throttle')) || (store === 'dropbox' && p === '1500ms'));
			const activeProfiles = selectedProfiles.length ? selectedProfiles : [profiles[0]];
			for (const profile of activeProfiles) {
				for (const scenario of scenarios) {
					cells.push({store, size, profile, scenario});
				}
			}
		}
	}
	return cells;
}

export async function runSmoothSuite(options = {}) {
	const seed = options.seed ?? 20261205;
	const cells = buildMatrixCells(options);
	const specsBySize = new Map();
	const rows = [];
	for (const cell of cells) {
		if (!specsBySize.has(cell.size)) {
			specsBySize.set(cell.size, generateLibrarySpec(cell.size, seed));
		}
		const row = await runSmoothScenario({
			provider: cell.store,
			noteCount: cell.size,
			profileId: cell.profile,
			scenario: cell.scenario,
			seed,
			drivePageSize: options.drivePageSize ?? 1000,
			maxCpuMs: options.maxCpuMs ?? 90000,
			realLatency: options.realLatency ?? false,
			spec: specsBySize.get(cell.size),
		});
		rows.push(row);
		if (options.progress) {
			process.stderr.write(
				`[sync-smooth] ${row.runId} -> time=${row.timeToOtherDeviceMs}ms (cpu=${row.cpuMs}ms) req=${row.total} (429=${row.throttled429}) wake=${row.timerWakeUps} mem=${row.peakRssMiB}MiB state=${row.stateTrace.finalState}${row.aborted ? ' ABORTED=' + row.aborted : ''}\n`,
			);
		}
	}
	return rows;
}

export function formatSmoothMarkdown(rows) {
	const lines = [
		'| Run (Store / Profile / Size / Scenario / Seed) | Time to Peer (ms) | CPU (ms) | Reqs (L/G/P/R/429) | Bytes Out | Bytes In | Peak RSS (MiB) | Wake-ups | Final State | Faults (R/S/A/F/W) |',
		'| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |',
	];
	for (const r of rows) {
		const v = r.stateTrace.violations;
		const faults = `${v.syncedBeforeReadback.length}/${v.staleSessionSyncedAfterSave.length}/${v.attentionWithoutPerson.length}/${v.subsecondFlips.length}/${v.unendedWaiting.length}`;
		const stateLabel = r.aborted ? `${r.stateTrace.finalState} (${r.aborted})` : r.stateTrace.finalState;
		lines.push(
			`| \`${r.runId}\` | ${r.timeToOtherDeviceMs} | ${r.cpuMs} | ${r.total} (${r.list}/${r.get}/${r.put}/${r.remove}/${r.throttled429}) | ${r.bytesOut} | ${r.bytesIn} | ${r.peakRssMiB} | ${r.timerWakeUps} | ${stateLabel} | ${faults} |`,
		);
	}
	return lines.join('\n');
}

function parseArgs(argv) {
	const opts = {
		seed: 20261205,
		matrix: 'default',
		stores: [...STORES],
		sizes: [...DEFAULT_SIZES],
		profiles: Object.keys(PROFILES),
		scenarios: [...SCENARIOS],
		drivePageSize: 1000,
		maxCpuMs: 90000,
		realLatency: false,
		json: false,
		out: null,
		progress: true,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : null;
		if (arg === '--json') opts.json = true;
		else if (arg === '--quiet') opts.progress = false;
		else if (arg === '--real-latency') opts.realLatency = true;
		else if (arg === '--seed') opts.seed = Number(argv[++i]);
		else if (arg.startsWith('--seed=')) opts.seed = Number(val);
		else if (arg === '--matrix') opts.matrix = argv[++i];
		else if (arg.startsWith('--matrix=')) opts.matrix = val;
		else if (arg === '--stores') opts.stores = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
		else if (arg.startsWith('--stores=')) opts.stores = val.split(',').map(s => s.trim()).filter(Boolean);
		else if (arg === '--sizes') opts.sizes = argv[++i].split(',').map(Number);
		else if (arg.startsWith('--sizes=')) opts.sizes = val.split(',').map(Number);
		else if (arg === '--profiles') opts.profiles = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
		else if (arg.startsWith('--profiles=')) opts.profiles = val.split(',').map(s => s.trim()).filter(Boolean);
		else if (arg === '--scenarios') opts.scenarios = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
		else if (arg.startsWith('--scenarios=')) opts.scenarios = val.split(',').map(s => s.trim()).filter(Boolean);
		else if (arg === '--drive-page-size') opts.drivePageSize = Number(argv[++i]);
		else if (arg.startsWith('--drive-page-size=')) opts.drivePageSize = Number(val);
		else if (arg === '--max-scenario-cpu-ms') opts.maxCpuMs = Number(argv[++i]);
		else if (arg.startsWith('--max-scenario-cpu-ms=')) opts.maxCpuMs = Number(val);
		else if (arg === '--out') opts.out = argv[++i];
		else if (arg.startsWith('--out=')) opts.out = val;
		else throw new Error('Unknown argument: ' + arg);
	}
	return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const opts = parseArgs(process.argv.slice(2));
	const rows = await runSmoothSuite(opts);
	const output = opts.json ? JSON.stringify(rows, null, 2) : formatSmoothMarkdown(rows);
	if (opts.out) writeFileSync(opts.out, output + '\n');
	console.log(output);
}
