// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import {Blob} from 'node:buffer';
import {createHash, webcrypto} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

import {NATIVE_HOSTS, NATIVE_OPS} from '../shell/native-ops.mjs';
import {checkNativeOps} from './check-native-ops.mjs';
import {pageProductsSource} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plain = value => JSON.parse(JSON.stringify(value));

async function withTempRepo(mutate, fn) {
	const dir = mkdtempSync(join(tmpdir(), 'rapier-win-answers-'));
	try {
		cpSync(REPO_ROOT, dir, { recursive: true, filter: src => !src.includes('/.git') });
		mutate(dir);
		return await fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

let cachedTransportMod = null;
async function loadTransportModule() {
	if (cachedTransportMod) return cachedTransportMod;
	const directPath = join(REPO_ROOT, 'shell/native-transport.mjs');
	if (existsSync(join(REPO_ROOT, 'kit/json-depth.mjs')) && existsSync(join(REPO_ROOT, 'kit/limits.mjs'))) {
		cachedTransportMod = await import(pathToFileURL(directPath).href);
		return cachedTransportMod;
	}
	const stage = mkdtempSync(join(tmpdir(), 'rapier-transport-stage-'));
	process.once('exit', () => { try { rmSync(stage, { recursive: true, force: true }); } catch (_) {} });
	mkdirSync(join(stage, 'kit'), { recursive: true });
	mkdirSync(join(stage, 'shell'), { recursive: true });
	writeFileSync(join(stage, 'kit/limits.mjs'), 'export const MAX_TEXT_BYTES = 64 * 1024 * 1024;\n');
	writeFileSync(join(stage, 'kit/json-depth.mjs'), 'export class JsonDepthGuard { constructor(limit = 128) { this.limit = limit; } write() {} }\n');
	cpSync(directPath, join(stage, 'shell/native-transport.mjs'));
	cachedTransportMod = await import(pathToFileURL(join(stage, 'shell/native-transport.mjs')).href);
	return cachedTransportMod;
}

async function bootWindowsPage(transportMod, { onControl, onFrame, platformStateOverride = {} } = {}) {
	const sentControl = [];
	const sentFrames = [];
	const windowListeners = new Map();
	const dispatchedEvents = [];
	const activeTimers = new Set();

	const trackedSetTimeout = (fn, ms, ...rest) => {
		const id = setTimeout((...a) => {
			activeTimers.delete(id);
			fn(...a);
		}, ms, ...rest);
		activeTimers.add(id);
		return id;
	};
	const trackedClearTimeout = id => {
		activeTimers.delete(id);
		clearTimeout(id);
	};

	class FakeCustomEvent {
		constructor(type, init = {}) {
			this.type = type;
			this.detail = init.detail ?? null;
		}
	}
	class FakeEvent {
		constructor(type) { this.type = type; }
	}
	const DOMExceptionCtor = globalThis.DOMException || class DOMException extends Error {
		constructor(message = '', name = 'Error') {
			super(message);
			this.name = name;
		}
	};

	const defaultState = {
		platformId: 'windows',
		notesStoreGeneration: 'win-epoch-0001',
		capabilities: {
			documentPicker: true,
			saveAs: true,
			chooseSave: true,
			artifactExport: true,
			currentDocumentRead: true,
			openedFileBinding: true,
			saveInPlace: true,
			print: true,
			clipboardWrite: true,
			externalOpen: true,
			fileDetach: true,
			ownsRecoveryWriterBoundary: true,
			recents: true,
			windowClose: true,
			windowTheme: true,
			windowDocumentState: true,
			microphoneSettings: true,
			resources: true,
			originalFolder: true,
			newWindow: true,
			notesAttachmentOpen: true,
			notesAttachmentBytes: true,
			notesStore: true,
			share: true,
		},
		recents: [],
		pendingIntake: false,
		currentFileBound: true,
		currentFileAuthority: 'win-auth-1',
		currentFileGeneration: 'meta-1:' + 'a'.repeat(64),
		...platformStateOverride,
	};

	let hostOnMessage = null;
	const deliverToPage = payloadStr => {
		if (typeof hostOnMessage === 'function') hostOnMessage({ data: payloadStr });
	};

	const nativeHost = {
		get onmessage() { return hostOnMessage; },
		set onmessage(fn) { hostOnMessage = fn; },
		postMessage(raw) {
			const parsed = JSON.parse(raw);
			if (parsed && (Object.hasOwn(parsed, 'v') || Object.hasOwn(parsed, 'op'))) {
				sentFrames.push(parsed);
				queueMicrotask(async () => {
					if (!onFrame) return;
					const reply = await onFrame(parsed, { deliverToPage });
					if (reply !== undefined) deliverToPage(typeof reply === 'string' ? reply : JSON.stringify(reply));
				});
				return;
			}
			sentControl.push(parsed);
			queueMicrotask(async () => {
				if (parsed.operation === 'platform.state' && (!onControl || parsed.id.startsWith('host-'))) {
					const custom = onControl ? await onControl(parsed, { deliverToPage, defaultState }) : undefined;
					if (custom !== undefined) {
						deliverToPage(JSON.stringify(custom));
						return;
					}
					deliverToPage(JSON.stringify({ type: 'response', id: parsed.id, ok: true, result: defaultState }));
					return;
				}
				const reply = onControl ? await onControl(parsed, { deliverToPage, defaultState }) : { type: 'response', id: parsed.id, ok: true, result: {} };
				if (reply !== undefined) deliverToPage(typeof reply === 'string' ? reply : JSON.stringify(reply));
			});
		},
	};

	let intakeOnMessage = null;
	const nativeIntake = {
		get onmessage() { return intakeOnMessage; },
		set onmessage(fn) { intakeOnMessage = fn; },
		postMessage() {},
	};

	const storageMap = new Map();
	const makeStorage = () => ({
		getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
		setItem: (k, v) => storageMap.set(k, String(v)),
		removeItem: k => storageMap.delete(k),
	});

	const locationObj = {
		origin: 'https://rapier.local',
		protocol: 'https:',
		hostname: 'rapier.local',
		pathname: '/rapier.html',
		search: '',
		hash: '',
		href: 'https://rapier.local/rapier.html',
	};

	const documentObj = {
		head: { appendChild() {} },
		body: { classList: { contains: () => false } },
		documentElement: { setAttribute() {}, removeAttribute() {}, style: { setProperty() {}, removeProperty() {} } },
		getElementById: () => null,
		querySelector: () => null,
		createElement: () => ({ setAttribute() {}, style: {} }),
		addEventListener() {},
		removeEventListener() {},
	};

	const sandbox = {
		console,
		DOMException: DOMExceptionCtor,
		setTimeout: trackedSetTimeout,
		clearTimeout: trackedClearTimeout,
		queueMicrotask,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Blob,
		URL,
		btoa: s => Buffer.from(s, 'binary').toString('base64'),
		atob: s => Buffer.from(s, 'base64').toString('binary'),
		crypto: webcrypto,
		CustomEvent: FakeCustomEvent,
		Event: FakeEvent,
		location: locationObj,
		history: { state: null, length: 1, pushState() {}, replaceState() {}, go() {} },
		navigator: { userAgent: 'Mozilla/5.0 Windows', clipboard: null, locks: null },
		localStorage: makeStorage(),
		sessionStorage: makeStorage(),
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		RapierPreferenceDefinitions: { PREFERENCE_ACCENTS: Object.freeze({}), PREFERENCE_DEFINITIONS: Object.freeze({}) },
		RapierNativeTransport: transportMod,
		RapierTextCodec: {
			maxDocumentBytes: 64 * 1024 * 1024,
			async readDocumentRecord(blob) {
				const bytes = new Uint8Array(await blob.arrayBuffer());
				return { text: new TextDecoder().decode(bytes), bom: false, encoding: 'utf-8', bytes: bytes.byteLength };
			},
		},
		__RAPIER_NATIVE_PLATFORM_ID: 'windows',
		__RAPIER_NATIVE_APP: 'rapier',
		__RAPIER_NATIVE_WINDOW: 1,
		RapierHost: nativeHost,
		RapierIntake: nativeIntake,
		document: documentObj,
		addEventListener(type, fn) {
			if (!windowListeners.has(type)) windowListeners.set(type, []);
			windowListeners.get(type).push(fn);
		},
		removeEventListener(type, fn) {
			const list = windowListeners.get(type) || [];
			const idx = list.indexOf(fn);
			if (idx >= 0) list.splice(idx, 1);
		},
		dispatchEvent(ev) {
			dispatchedEvents.push(ev);
			for (const fn of windowListeners.get(ev.type) || []) fn(ev);
			return true;
		},
	};
	sandbox.window = sandbox;
	sandbox.self = sandbox;
	sandbox.top = sandbox;
	sandbox.globalThis = sandbox;

	const context = vm.createContext(sandbox);
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), context, { filename: 'rapier-products.js' });
	const code = readFileSync(join(REPO_ROOT, 'shell/platform.js'), 'utf8');
	vm.runInContext(code, context, { filename: 'shell/platform.js' });
	await new Promise(r => setTimeout(r, 15));
	return {
		close() {
			for (const id of activeTimers) clearTimeout(id);
			activeTimers.clear();
		},
		platform: sandbox.RapierPlatform,
		sentControl,
		sentFrames,
		dispatchedEvents,
		deliverToPage,
	};
}

test('check-native-ops passes on repo with frozen table and zero unexplained Windows disagreements', async () => {
	assert.equal(Object.isFrozen(NATIVE_OPS), true);
	assert.equal(Object.isFrozen(NATIVE_HOSTS), true);
	const result = await checkNativeOps(REPO_ROOT, { bustCache: true });
	assert.equal(result.ok, true, result.errors.join('\n'));
	assert.equal(result.counts.windows, 92);

	for (const spec of Object.values(NATIVE_OPS)) {
		for (const diff of spec.disagreements) {
			if (/\bwindows\b/i.test(diff)) {
				assert.match(diff, /\bbecause\b/i, `${spec.name} Windows disagreement must state why`);
			}
		}
	}
});

test('check-native-ops refuses every mismatched Windows answer shape, dual-lane leak and missing capability', async () => {
	await withTempRepo(dir => {
		const p = join(dir, 'windows/rapier.cpp');
		const s = readFileSync(p, 'utf8').replace(
			'answer.Insert(L"status", StringValue(L"missing"));',
			'answer.Insert(L"checked", BoolValue(true));'
		);
		writeFileSync(p, s);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('file.checkExternal') && e.includes('checked') && e.includes('repo/windows/rapier.cpp')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'windows/rapier.cpp');
		const s = readFileSync(p, 'utf8').replace('result.Insert(L"accepted", BoolValue(true));\n  result.Insert(L"chunkBytes"', 'result.Insert(L"chunkBytes"');
		writeFileSync(p, s);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('transfer.begin') && e.includes('accepted')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'windows/rapier.cpp');
		const s = readFileSync(p, 'utf8').replace(
			'result.Insert(L"status", StringValue(L"writing"));',
			'result.Insert(L"inFlight", BoolValue(true));'
		);
		writeFileSync(p, s);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('transfer.cancel') && e.includes('inFlight')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'windows/notes-port.h');
		const s = readFileSync(p, 'utf8').replace(
			'replyBytes = Base64Encode(bytes);\n    out["offset"] = Json(static_cast<std::int64_t>(offset));',
			'out["offset"] = Json(offset);\n    out["bytes"] = Json(Base64Encode(bytes));'
		);
		writeFileSync(p, s);
		const cppPath = join(dir, 'windows/rapier.cpp');
		const cpp = readFileSync(cppPath, 'utf8').replace(
			'if (RapierNotes::ByteOperation(step)) { HostResponse(id, false, JsonObject(), L"Only byte operations cross as frames"); return; }',
			''
		);
		writeFileSync(cppPath, cpp);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('notes.store.read.chunk') && e.includes('meta.result')));
		assert.ok(res.errors.some(e => e.includes('notes.store.write.chunk') && e.includes('JSON control')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'windows/rapier.cpp');
		const s = readFileSync(p, 'utf8').replace('HostResponseNull(id);', 'HostResponse(id, true);');
		writeFileSync(p, s);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('notes.store.seal.pending') && e.includes('null')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'shell/native-ops.mjs');
		const s = readFileSync(p, 'utf8');
		const cut = s.replace(/(op\('window\.new', WINDOWS, \{\}, \['opened'\], '[^']*', \{\n\t\tdisagreements: \[)'[^\n]*'(\],)/, '$1$2');
		assert.notEqual(cut, s, 'the mutation found window.new\'s explanation');
		writeFileSync(p, cut);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('window.new') && e.includes('newWindow')));
	});

	await withTempRepo(dir => {
		const p = join(dir, 'shell/native-ops.mjs');
		const s = readFileSync(p, 'utf8').replace(
			"op('clipboard.write', WINDOWS, { text: 'string', html: 'string' }, ['copied'], 'Write plain text and HTML formats to the native desktop clipboard.'),",
			"op('clipboard.write', WINDOWS, { text: 'string', html: 'string' }, ['copied'], 'Write plain text and HTML formats to the native desktop clipboard.', { disagreements: ['windows differs from page'] }),"
		);
		writeFileSync(p, s);
	}, async dir => {
		const res = await checkNativeOps(dir, { bustCache: true });
		assert.equal(res.ok, false);
		assert.ok(res.errors.some(e => e.includes('clipboard.write') && e.includes('does not explain why')));
	});
});

test('runtime: file.checkExternal answers {status, fileGeneration} and dispatches rapier:file-changed without duplicates', async () => {
	const transportMod = await loadTransportModule();
	const replies = [
		{ status: 'unchanged' },
		{ status: 'changed', fileGeneration: 'meta-2:' + 'b'.repeat(64) },
		{ status: 'changed', fileGeneration: 'meta-2:' + 'b'.repeat(64) },
		{ status: 'unchanged' },
		{ status: 'missing' },
		{ status: 'missing' },
	];
	const env = await bootWindowsPage(transportMod, {
		onControl(req) {
			if (req.operation === 'file.checkExternal') {
				assert.deepEqual(req.arguments, { documentAuthority: 'win-auth-1' });
				return { type: 'response', id: req.id, ok: true, result: replies.shift() };
			}
			return undefined;
		},
	});
	try {
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), false);
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), true);
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), false);
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), false);
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), true);
		assert.equal(await env.platform.files.checkExternalChange('win-auth-1'), false);

		const changes = plain(env.dispatchedEvents.filter(e => e.type === 'rapier:file-changed').map(e => e.detail));
		assert.deepEqual(changes, [
			{ documentAuthority: 'win-auth-1', fileGeneration: 'meta-2:' + 'b'.repeat(64) },
			{ documentAuthority: 'win-auth-1', missing: true },
		]);
	} finally {
		env.close();
	}
});

test('runtime: transfer.begin and transfer.cancel honor accepted, conditional args and writing status', async () => {
	const transportMod = await loadTransportModule();
	let mode = 'normal';
	const env = await bootWindowsPage(transportMod, {
		onControl(req, { deliverToPage }) {
			if (req.operation === 'transfer.begin') {
				if (mode === 'hold-begin') return undefined;
				const digest = createHash('sha256').update('hello windows').digest('hex');
				assert.equal(req.arguments.payloadDigest, digest);
				return {
					type: 'response',
					id: req.id,
					ok: true,
					result: { accepted: true, chunkBytes: 131072, generation: 'tx-gen-1' },
				};
			}
			if (req.operation === 'transfer.end') {
				queueMicrotask(() => {
					deliverToPage(JSON.stringify({
						type: 'event',
						event: 'document.saveResult',
						detail: {
							requestId: req.arguments.requestId,
							purpose: 'saveInPlace',
							documentAuthority: 'win-auth-1',
							documentGeneration: 1,
							documentRevision: 1,
							payloadLength: 13,
							payloadDigest: createHash('sha256').update('hello windows').digest('hex'),
							status: 'confirmed',
							ok: true,
							verified: true,
							bindingPublished: true,
							destinationName: 'Note.md',
							destinationSelected: false,
							path: 'C:\\Docs\\Note.md',
							fileGeneration: 'meta-3:' + 'c'.repeat(64),
						},
					}));
				});
				return { type: 'response', id: req.id, ok: true, result: { accepted: true, picker: false } };
			}
			if (req.operation === 'document.ackSaveResult') {
				return { type: 'response', id: req.id, ok: true, result: { acknowledged: true } };
			}
			if (req.operation === 'transfer.cancel') {
				return {
					type: 'response',
					id: req.id,
					ok: true,
					result: { accepted: false, cancelled: true, status: 'cancelled' },
				};
			}
			return undefined;
		},
		onFrame(frame) {
			if (frame.op === 'transfer.chunk') {
				assert.equal(frame.generation, 'tx-gen-1');
				return {
					v: 1,
					op: 'transfer.chunk',
					requestId: frame.requestId,
					generation: 'tx-gen-1',
					meta: { ok: true, result: { sequence: frame.meta.sequence, received: 13 } },
				};
			}
			return undefined;
		},
	});
	try {
		const blob = new Blob([Buffer.from('hello windows', 'utf8')], { type: 'text/markdown' });
		const saved = await env.platform.files.saveInPlace(blob, 'Note.md', {
			documentAuthority: 'win-auth-1',
			documentGeneration: 1,
			documentRevision: 1,
			fileGeneration: 'meta-1:' + 'a'.repeat(64),
		});
		assert.equal(saved.confirmed, true);
		const beginCall = env.sentControl.find(c => c.operation === 'transfer.begin');
		assert.equal(Object.hasOwn(beginCall.arguments, 'chosenDestination'), false);
		assert.equal(Object.hasOwn(beginCall.arguments, 'exclusiveNewDestination'), false);

		mode = 'hold-begin';
		const controller = new AbortController();
		const pendingSave = env.platform.files.saveInPlace(blob, 'Note.md', {
			documentAuthority: 'win-auth-1',
			documentGeneration: 2,
			documentRevision: 2,
			signal: controller.signal,
		});
		await new Promise(r => setTimeout(r, 15));
		controller.abort();
		const cancelled = await pendingSave;
		assert.equal(cancelled.status, 'cancelled');
		assert.equal(cancelled.confirmed, false);
	} finally {
		env.close();
	}
});

test('runtime: Notes byte operations cross on the transport frame lane and decode read.chunk bytes as Uint8Array', async () => {
	const transportMod = await loadTransportModule();
	const staged = new Map();
	const env = await bootWindowsPage(transportMod, {
		onControl(req) {
			if (req.operation === 'notes.store.seal.pending') {
				return { type: 'response', id: req.id, ok: true, result: null };
			}
			if (req.operation === 'notes.store.lock.acquire') {
				assert.deepEqual(req.arguments, { id: 'lease-1', name: 'rapier-notes:notes', ifAvailable: true });
				return { type: 'response', id: req.id, ok: true, result: { acquired: true } };
			}
			return undefined;
		},
		onFrame(frame) {
			assert.equal(frame.generation, 'win-epoch-0001');
			assert.equal(Object.hasOwn(frame, 'payload'), false);
			if (frame.op === 'notes.store.write.chunk') {
				const raw = Buffer.from(frame.bytes, 'base64');
				staged.set(frame.meta.id, raw);
				return {
					v: 1,
					op: frame.op,
					requestId: frame.requestId,
					generation: frame.generation,
					meta: { ok: true, result: { offset: frame.meta.offset + raw.length } },
				};
			}
			if (frame.op === 'notes.store.read.chunk') {
				const raw = staged.get('w-1').subarray(frame.meta.offset, frame.meta.offset + frame.meta.size);
				return {
					v: 1,
					op: frame.op,
					requestId: frame.requestId,
					generation: frame.generation,
					meta: { ok: true, result: { offset: frame.meta.offset } },
					bytes: raw.toString('base64'),
				};
			}
			if (frame.op === 'notes.store.recording.append') {
				const raw = Buffer.from(frame.bytes, 'base64');
				return {
					v: 1,
					op: frame.op,
					requestId: frame.requestId,
					generation: frame.generation,
					meta: { ok: true, result: { offset: frame.meta.offset + raw.length } },
				};
			}
			return undefined;
		},
	});
	try {
		const writeAns = await env.platform.host.notesStore('notes.store.write.chunk', {
			id: 'w-1',
			offset: 0,
			bytes: new Uint8Array([0x52, 0x61, 0x70, 0x69, 0x65, 0x72]),
		});
		assert.deepEqual(plain(writeAns), { offset: 6 });

		const readAns = await env.platform.host.notesStore('notes.store.read.chunk', { id: 'r-1', offset: 0, size: 6 });
		assert.equal(readAns.offset, 0);
		assert.ok(readAns.bytes instanceof Uint8Array, 'read.chunk result.bytes must be Uint8Array');
		assert.deepEqual(Array.from(readAns.bytes), [0x52, 0x61, 0x70, 0x69, 0x65, 0x72]);

		const recAns = await env.platform.host.notesStore('notes.store.recording.append', {
			name: '.rapier-recording-' + '0'.repeat(32) + '-clip.partial',
			offset: 0,
			bytes: new Uint8Array([1, 2, 3]),
		});
		assert.deepEqual(plain(recAns), { offset: 3 });

		assert.equal(env.sentControl.some(c => c.operation.endsWith('.chunk') || c.operation.endsWith('.append')), false);
		assert.equal(await env.platform.host.notesStore('notes.store.seal.pending', {}), null);
		assert.deepEqual(
			plain(await env.platform.host.notesStore('notes.store.lock.acquire', { id: 'lease-1', name: 'rapier-notes:notes', ifAvailable: true })),
			{ acquired: true }
		);
	} finally {
		env.close();
	}
});

test('runtime: capabilities, window.new, notes.attachment.*, file.readCurrent, recent.note and folder.close match Windows answers', async () => {
	const transportMod = await loadTransportModule();
	let attachmentReceived = Buffer.alloc(0);

	const env = await bootWindowsPage(transportMod, {
		onControl(req) {
			switch (req.operation) {
				case 'window.new':
					return { type: 'response', id: req.id, ok: true, result: { opened: true } };
				case 'notes.attachment.begin':
					return {
						type: 'response',
						id: req.id,
						ok: true,
						result: { generation: req.arguments.generation, chunkBytes: 131072 },
					};
				case 'notes.attachment.open':
					assert.equal(typeof req.arguments.requestId, 'string');
					assert.equal(typeof req.arguments.generation, 'string');
					assert.equal(Object.hasOwn(req.arguments, 'name'), false);
					return { type: 'response', id: req.id, ok: true, result: { opened: true } };
				case 'file.readCurrent':
					assert.deepEqual(req.arguments, { documentAuthority: 'win-auth-1' });
					return { type: 'response', id: req.id, ok: true, result: { cancelled: true } };
				case 'folder.close':
					return { type: 'response', id: req.id, ok: true, result: {} };
				case 'recent.note':
					return { type: 'response', id: req.id, ok: true, result: {} };
				default:
					return undefined;
			}
		},
		onFrame(frame) {
			if (frame.op === 'notes.attachment.chunk') {
				const chunk = Buffer.from(frame.bytes, 'base64');
				attachmentReceived = Buffer.concat([attachmentReceived, chunk]);
				return {
					v: 1,
					op: frame.op,
					requestId: frame.requestId,
					generation: frame.generation,
					meta: { ok: true, result: { sequence: frame.meta.sequence, received: attachmentReceived.length } },
				};
			}
			return undefined;
		},
	});
	try {
		assert.equal(typeof env.platform.host.newWindow, 'function');
		assert.equal(typeof env.platform.host.openAttachment, 'function');
		assert.equal(env.platform.host.pinNote, null);

		assert.equal(await env.platform.host.newWindow(), true);

		const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
		const openRes = await env.platform.host.openAttachment('Spec.pdf', () => new Blob([pdfBytes], { type: 'application/pdf' }));
		assert.deepEqual(plain(openRes), { opened: true });
		assert.deepEqual(new Uint8Array(attachmentReceived), pdfBytes);

		assert.equal(await env.platform.files.readCurrent('win-auth-1'), null);

		env.platform.files.noteRecent('Readme.md', 'C:\\Docs\\Readme.md', 'win-auth-1');
		await new Promise(r => setTimeout(r, 10));
		const recentCall = env.sentControl.find(c => c.operation === 'recent.note');
		assert.deepEqual(recentCall.arguments, {
			name: 'Readme.md',
			path: 'C:\\Docs\\Readme.md',
			documentAuthority: 'win-auth-1',
		});
		assert.equal(typeof env.platform.files.recents()[0].ts, 'number');

		assert.deepEqual(plain(await env.platform.host.originalFolder.close('stale-token')), {});
	} finally {
		env.close();
	}
});
