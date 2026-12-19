// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {applyNativeOnly} from './native-only.mjs';
import * as RapierPreferenceDefinitions from '../shell/preferences.mjs';
import * as RapierNativeOps from '../shell/native-ops.mjs';
import * as RapierNativeTransport from '../shell/native-transport.mjs';
import {createNativeByteStore, createNativeNotesLocks} from '../notes/native-store.mjs';
import {Folder} from '../notes/original-folder/core.mjs';
import {nativeTree} from '../notes/original-folder/native.mjs';
import {createFolderPlainStore} from '../notes/plain-folder.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(repoRoot, 'ios-rapier', 'Rapier');

function sha256Hex(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function extractBootstrapScript() {
	const bridgeSwift = readFileSync(join(iosDir, 'RapierBridge.swift'), 'utf8');
	const pencilSwift = readFileSync(join(iosDir, 'RapierPencil.swift'), 'utf8');
	const patchMatch = /static let pencilPatchScript = """\n([\s\S]*?)\n\s*"""/.exec(pencilSwift);
	assert.ok(patchMatch, 'RapierPencil.swift must export pencilPatchScript');
	const bootMatch = /let source = """\n([\s\S]*?)\n\s*"""/.exec(bridgeSwift);
	assert.ok(bootMatch, 'RapierBridge.swift must export makeBootstrapUserScript source');
	return bootMatch[1]
		.replaceAll('\\(Self.hostHandlerName)', 'rapierHost')
		.replaceAll('\\(Self.intakeHandlerName)', 'rapierIntake')
		.replaceAll('\\(RapierPencilObserver.pencilPatchScript)', patchMatch[1])
		.replaceAll('\\(Self.systemFontScript)', /static let systemFontScript = """\n([\s\S]*?)\n\s*"""/.exec(bridgeSwift)[1]);
}

test('RapierBridge bootstrap + iOS-split shell/platform.js handshake, paints=true, JSON RPC, v:1 byte frames, and RapierIntake', async () => {
	const bootstrap = extractBootstrapScript();
	const platformSplit = applyNativeOnly(
		'shell/platform.js',
		readFileSync(join(repoRoot, 'shell', 'platform.js'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);

	const events = [];
	const hostReceived = [];
	const intakeReceived = [];
	let storedChunk = Buffer.from('Hello iOS Rapier byte frame!');
	let writtenBytes = Buffer.alloc(0);

	const cssProps = {};
	const listeners = new Map();
	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Promise,
		TextEncoder,
		TextDecoder,
		URL,
		URLSearchParams,
		Blob,
		crypto: globalThis.crypto,
		btoa: str => Buffer.from(str, 'binary').toString('base64'),
		atob: str => Buffer.from(str, 'base64').toString('binary'),
		CustomEvent: class CustomEvent {
			constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
		},
		Event: class Event {
			constructor(type) { this.type = type; }
		},
		EventTarget,
		location: {href: 'http://127.0.0.1:47195/rapier.html', origin: 'http://127.0.0.1:47195', protocol: 'http:', pathname: '/rapier.html', search: '', hash: ''},
		navigator: {userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5, onLine: true},
		document: {
			documentElement: {
				style: {setProperty(k, v) { cssProps[k] = v; }, removeProperty(k) { delete cssProps[k]; }},
				classList: {add() {}, remove() {}, toggle() {}},
			},
			body: {classList: {contains: () => false}},
			head: {appendChild() {}},
			querySelector: () => null,
			getElementById: () => null,
			createElement: tag => ({tag, id: '', textContent: ''}),
			addEventListener() {},
		},
		addEventListener(type, fn) {
			if (!listeners.has(type)) listeners.set(type, []);
			listeners.get(type).push(fn);
		},
		removeEventListener(type, fn) {
			const arr = listeners.get(type);
			if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
		},
		dispatchEvent(ev) {
			events.push(ev);
			for (const fn of (listeners.get(ev.type) || [])) fn(ev);
			return true;
		},
		webkit: {
			messageHandlers: {
				rapierHost: {
					postMessage(payload) {
						hostReceived.push(payload);
						const msg = typeof payload === 'string' ? JSON.parse(payload) : payload;
						if (msg && msg.v === 1) {
							const {op, requestId, generation, meta, bytes} = msg;
							if (op === 'notes.store.write.chunk') {
								const chunk = Buffer.from(bytes || '', 'base64');
								writtenBytes = Buffer.concat([writtenBytes, chunk]);
								queueMicrotask(() => sandbox.window.__rapierDeliver(JSON.stringify({
									v: 1, op, requestId, generation: generation ?? null,
									meta: {ok: true, result: {offset: (meta.offset || 0) + chunk.length}},
								})));
							} else if (op === 'notes.store.read.chunk') {
								const slice = storedChunk.subarray(meta.offset, meta.offset + meta.size);
								queueMicrotask(() => sandbox.window.__rapierDeliver(JSON.stringify({
									v: 1, op, requestId, generation: generation ?? null,
									meta: {ok: true, result: {offset: meta.offset}},
									bytes: slice.toString('base64'),
								})));
							}
							return;
						}
						const {id, operation, arguments: args} = msg;
						if (!id) return;
						let result = {};
						if (operation === 'platform.state') {
							result = {
								platform: 'ios',
								native: true,
								app: 'rapier',
								network: true,
								windowSlot: 1,
								binaryTransport: false,
								capabilities: {
									documentPicker: true, saveInPlace: true, saveAs: true, artifactExport: true,
									currentDocumentRead: true, openedFileBinding: true, fileDetach: true, recents: true,
									share: true, print: true, clipboardWrite: true, externalOpen: true, windowTheme: true,
									windowDocumentState: true, ownsRecoveryWriterBoundary: true, resources: true,
									notesStore: true, notesAttachmentOpen: true, notesAttachmentBytes: true,
									originalFolder: true, syncTransport: true, network: true, exclusiveNewDestination: true,
								},
								document: {bound: false, name: null, authority: null, fileGeneration: null},
								recents: [],
								windowInsets: {top: 47, bottom: 34, left: 0, right: 0, imeBottom: 0, imeVisible: false, windowHeight: 844},
							};
						} else if (operation === 'resources.status') {
							result = {id: args.id, status: 'ready', bundled: true};
						} else if (operation === 'clipboard.write') {
							result = {copied: true};
						} else if (operation === 'document.print') {
							result = {started: true};
						} else if (operation === 'notes.store.prepare') {
							result = {writable: true};
						} else if (operation === 'notes.store.read.begin') {
							result = {size: storedChunk.length, modified: 1700000000000};
						} else if (operation === 'notes.store.write.begin') {
							writtenBytes = Buffer.alloc(0);
							result = {};
						} else if (operation === 'notes.store.write.commit') {
							storedChunk = Buffer.from(writtenBytes);
							result = {written: true};
						}
						queueMicrotask(() => sandbox.window.__rapierDeliver(JSON.stringify({
							type: 'response', id, ok: true, result,
						})));
					},
				},
				rapierIntake: {
					postMessage(payload) {
						intakeReceived.push(typeof payload === 'string' ? JSON.parse(payload) : payload);
					},
				},
			},
		},
	};
	sandbox.window = sandbox;
	sandbox.globalThis = sandbox;
	sandbox.self = sandbox;

	vm.createContext(sandbox);
	vm.runInContext(bootstrap, sandbox);
	assert.equal(typeof sandbox.RapierHost.postMessage, 'function');
	assert.equal(typeof sandbox.RapierIntake.postMessage, 'function');
	const probeFn = () => {};
	sandbox.RapierHost.onmessage = probeFn;
	assert.equal(sandbox.RapierHost.onmessage, probeFn);
	sandbox.RapierHost.onmessage = null;

	sandbox.RapierPreferenceDefinitions = RapierPreferenceDefinitions;
	sandbox.RapierNativeOps = RapierNativeOps;
	sandbox.RapierNativeTransport = RapierNativeTransport;
	vm.runInContext(platformSplit, sandbox);

	await sandbox.RapierPlatform.environment.ready();
	assert.equal(sandbox.RapierPlatform.environment.id, 'ios');
	assert.equal(sandbox.RapierPlatform.environment.native, true);
	assert.equal(sandbox.RapierPlatform.environment.paints, true, 'iOS Rapier must enable full Watercolor/Oil/Acrylic painting');
	assert.equal(sandbox.RapierPlatform.environment.network, true);
	assert.ok(sandbox.RapierPlatform.host.originalFolder, 'originalFolder host API must be exposed');
	assert.ok(sandbox.RapierPlatform.host.syncTransport, 'syncTransport host API must be exposed');
	assert.ok(sandbox.RapierPlatform.host.notesStore, 'notesStore host API must be exposed');

	const mathStatus = await sandbox.RapierPlatform.resources.status('rapier-math');
	assert.equal(mathStatus.status, 'ready');

	const store = createNativeByteStore({call: sandbox.RapierPlatform.host.notesStore});
	assert.equal(await store.prepare(), true);
	const payload = new TextEncoder().encode('# Note on iPhone\n\nPlain Markdown!');
	await store.write('hello.md', payload);
	const readBack = await store.read('hello.md');
	assert.deepEqual(Array.from(readBack), Array.from(payload));

	sandbox.__rapierDeliver(JSON.stringify({
		type: 'event',
		name: 'windowInsets.changed',
		detail: {top: 59, bottom: 320, left: 0, right: 0, imeBottom: 320, imeVisible: true, windowHeight: 852},
	}));
	assert.ok(Object.keys(cssProps).length > 0, 'windowInsets.changed must update root inset CSS variables');

	assert.ok(intakeReceived.some(m => m.type === 'ready'), 'platform.js must signal ready on window.RapierIntake');
});

test('Files folder broker contract: open, sibling pictures via relative, checked save, keep-both conflict, and Folder Sync', async () => {
	if (typeof Uint8Array.fromBase64 !== 'function') {
		Uint8Array.fromBase64 = b64 => new Uint8Array(Buffer.from(b64, 'base64'));
	}
	if (typeof Uint8Array.prototype.toBase64 !== 'function') {
		Uint8Array.prototype.toBase64 = function () { return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64'); };
	}
	const dir = mkdtempSync(join(tmpdir(), 'rapier-ios-folder-'));
	try {
		mkdirSync(join(dir, 'attachments'), {recursive: true});
		const noteBytes = Buffer.from('# Trip\n\n![beach](attachments/beach.png)\n');
		const picBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
		writeFileSync(join(dir, 'trip.md'), noteBytes);
		writeFileSync(join(dir, 'attachments', 'beach.png'), picBytes);

		let serial = 0;
		const pins = new Map();
		const cursors = new Map();
		const reads = new Map();
		const writes = new Map();
		const statVer = full => {
			const s = statSync(full);
			return {
				size: s.size,
				mtimeMs: s.mtimeMs,
				isDirectory: s.isDirectory(),
				version: `${s.dev}:${s.ino}:${s.size}:${Math.trunc(s.mtimeMs)}:${Math.trunc(s.ctimeMs)}`,
			};
		};
		const pinPath = (displayPath) => {
			const full = displayPath ? join(dir, displayPath) : dir;
			const st = statVer(full);
			const id = String(++serial);
			const row = {
				id,
				name: displayPath ? displayPath.split('/').at(-1) : 'Vault',
				displayPath,
				kind: st.isDirectory ? 'directory' : 'file',
				size: st.size,
				version: st.version,
			};
			pins.set(id, {...row, full});
			return row;
		};
		const rootRow = pinPath('');
		const brokerCall = async (method, args = {}) => {
			if (method === 'lookup') {
				const full = args.path ? join(dir, args.path) : dir;
				if (!existsSync(full)) return {error: 'missing'};
				return {value: pinPath(args.path || '')};
			}
			if (method === 'relative') {
				if (!pins.has(args.id)) return {error: 'stale_locator'};
				const full = args.path ? join(dir, args.path) : dir;
				if (!existsSync(full)) return {error: 'missing'};
				return {value: pinPath(args.path)};
			}
			if (method === 'retain') {
				const p = pins.get(args.id);
				if (!p) return {error: 'stale_locator'};
				return {value: pinPath(p.displayPath)};
			}
			if (method === 'release') {
				for (const id of (args.ids || [args.id])) if (id && id !== rootRow.id) pins.delete(id);
				return {value: true};
			}
			if (method === 'validate') {
				const p = pins.get(args.id);
				if (!p || !existsSync(p.full)) return {error: 'stale_locator'};
				const st = statVer(p.full);
				return {value: {size: st.size, version: st.version}};
			}
			if (method === 'listStart') {
				const p = pins.get(args.id);
				if (!p) return {error: 'stale_locator'};
				const cid = String(++serial);
				cursors.set(cid, {dirPath: p.displayPath, names: readdirSync(p.full).sort(), at: 0});
				return {value: cid};
			}
			if (method === 'listNext') {
				const c = cursors.get(args.cursor);
				if (!c) return {error: 'stale_cursor'};
				const slice = c.names.slice(c.at, c.at + (args.limit || 128));
				c.at += slice.length;
				const entries = slice.map(name => pinPath(c.dirPath ? c.dirPath + '/' + name : name));
				const done = c.at >= c.names.length;
				if (done) cursors.delete(args.cursor);
				return {value: {entries, done, skipped: 0}};
			}
			if (method === 'listClose') { cursors.delete(args.cursor); return {value: true}; }
			if (method === 'readStart') {
				const p = pins.get(args.id);
				const data = readFileSync(p.full);
				const st = statVer(p.full);
				const rid = String(++serial);
				reads.set(rid, {data, version: st.version});
				return {value: {read: rid, size: data.length, version: st.version, mtimeMs: st.mtimeMs}};
			}
			if (method === 'readChunk') {
				const r = reads.get(args.read);
				const slice = args.length === 0 ? Buffer.alloc(0) : r.data.subarray(args.offset, args.offset + args.length);
				return {value: {data: slice.toString('base64'), version: r.version}};
			}
			if (method === 'readClose') { reads.delete(args.read); return {value: true}; }
			if (method === 'writeStart') {
				const p = pins.get(args.id);
				const wid = String(++serial);
				writes.set(wid, {pin: p, size: args.size, expected: args.expected || null, digest: args.digest, chunks: []});
				return {value: wid};
			}
			if (method === 'writeChunk') {
				const w = writes.get(args.write);
				w.chunks.push(Buffer.from(args.data, 'base64'));
				return {value: args.offset + w.chunks.at(-1).length};
			}
			if (method === 'writeFinish') {
				const w = writes.get(args.write);
				const buf = Buffer.concat(w.chunks);
				assert.equal(sha256Hex(buf), w.digest);
				let matched = true;
				if (w.expected) {
					const live = readFileSync(w.pin.full);
					const liveStat = statVer(w.pin.full);
					matched = liveStat.size === w.expected.size && liveStat.version === w.expected.version && sha256Hex(live) === w.expected.digest;
					if (matched && w.digest === w.expected.digest) return {value: {status: 'unchanged', metadata: {size: liveStat.size, version: liveStat.version}}};
				}
				if (matched) {
					writeFileSync(w.pin.full, buf);
					const fresh = pinPath(w.pin.displayPath);
					return {value: {status: 'saved', row: fresh, metadata: {size: fresh.size, version: fresh.version}, destinationName: fresh.name}};
				}
				const siblingName = w.pin.name.replace(/(\.[^.]+)$/, ' (edited)$1');
				writeFileSync(join(dirname(w.pin.full), siblingName), buf);
				return {value: {status: 'kept-both', destinationName: siblingName}};
			}
			if (method === 'writeClose') { writes.delete(args.write); return {value: true}; }
			if (method === 'mkdir') {
				const p = pins.get(args.id);
				const nextPath = p.displayPath ? p.displayPath + '/' + args.name : args.name;
				mkdirSync(join(dir, nextPath), {recursive: true});
				return {value: pinPath(nextPath)};
			}
			if (method === 'create') {
				const p = pins.get(args.id);
				const nextPath = p.displayPath ? p.displayPath + '/' + args.name : args.name;
				const full = join(dir, nextPath);
				if (existsSync(full)) return {error: 'destination_exists'};
				writeFileSync(full, '');
				return {value: pinPath(nextPath)};
			}
			if (method === 'rename') {
				const p = pins.get(args.id);
				const parentPath = p.displayPath.includes('/') ? p.displayPath.slice(0, p.displayPath.lastIndexOf('/')) : '';
				const nextPath = parentPath ? parentPath + '/' + args.name : args.name;
				const dest = join(dir, nextPath);
				if (existsSync(dest)) return {error: 'destination_exists'};
				renameSync(p.full, dest);
				return {value: pinPath(nextPath)};
			}
			if (method === 'remove') {
				const p = pins.get(args.id);
				const target = join(p.full, args.name);
				if (existsSync(target)) unlinkSync(target);
				return {value: true};
			}
			if (method === 'stats') return {value: {metadata: 1, entries: 1, bodyReads: 1, bodyBytes: 1, writes: 1}};
			return {error: 'unsupported'};
		};

		const capabilities = {
			provider: 'ios', read: true, write: true, create: true, rename: true,
			checkedSave: true, verifiedWriteBack: true, pinnedIdentity: true,
			confinedRead: true, coherentRead: true, parentAnchored: true,
			boundedEnumeration: true, conditionalCommit: false,
		};
		const call = async (method, args = {}) => {
			const reply = await brokerCall(method, args);
			if (reply.error) throw Object.assign(new Error(reply.error), {code: reply.error});
			return reply.value;
		};
		const folder = new Folder(nativeTree({root: rootRow, capabilities}, call, async () => {}));

		let opened = null;
		for await (const page of folder.list()) {
			const tripEntry = page.entries.find(e => e.name === 'trip.md');
			if (tripEntry) {
				opened = await folder.open(tripEntry);
				break;
			}
		}
		assert.ok(opened, 'folder.list() + folder.open() must open trip.md');
		assert.equal(opened.text, '# Trip\n\n![beach](attachments/beach.png)\n');
		const pic = await folder.resource(opened, 'attachments/beach.png');
		assert.equal(pic.mime, 'image/png');
		assert.deepEqual(Array.from(new Uint8Array(await pic.blob.arrayBuffer())), Array.from(picBytes));
		pic.dispose();

		const updated = '# Trip\n\nSunny day!\n\n![beach](attachments/beach.png)\n';
		const saved = await folder.save(opened, updated);
		assert.equal(saved.status, 'saved');
		assert.equal(saved.verified, true);
		assert.equal(readFileSync(join(dir, 'trip.md'), 'utf8'), updated);

		writeFileSync(join(dir, 'trip.md'), '# Trip edited on Mac\n');
		const conflicting = '# Trip edited on iPhone\n';
		const kept = await folder.save(opened, conflicting);
		assert.equal(kept.status, 'retained-draft');
		assert.equal(kept.copyVerified, true);
		assert.equal(kept.destinationName, 'trip (edited).md');
		assert.equal(readFileSync(join(dir, 'trip.md'), 'utf8'), '# Trip edited on Mac\n');
		assert.equal(readFileSync(join(dir, 'trip (edited).md'), 'utf8'), '# Trip edited on iPhone\n');
		await folder.closeDocument(opened);

		const splitSyncWin = applyNativeOnly(
			'notes/sync-windows.mjs',
			readFileSync(join(repoRoot, 'notes', 'sync-windows.mjs'), 'utf8'),
			{nativeApps: true, iosRapier: true}
		);
		const modUrl = 'data:text/javascript;base64,' + Buffer.from(
			splitSyncWin.replace(
				"import {fail, refuse, asBytes} from './provider-http.mjs';",
				`import {fail, refuse, asBytes} from '${pathToFileURL(resolve(repoRoot, 'notes', 'provider-http.mjs')).href}';`
			)
		).toString('base64');
		const {createNativeFolderPicker} = await import(modUrl);
		const pick = createNativeFolderPicker({
			choose: async () => ({status: 'selected', token: 'tok-1', root: rootRow, capabilities}),
			call: async (_token, method, args) => brokerCall(method, args),
			close: async () => ({closed: true}),
		});
		const handle = await pick();
		const diskMap = new Map();
		const disk = {
			get: async k => diskMap.get(k) ?? null,
			set: async (k, v) => { diskMap.set(k, v); },
			delete: async k => { diskMap.delete(k); },
			keys: async () => [...diskMap.keys()],
		};
		const plainStore = createFolderPlainStore({handle, disk, interactive: true});
		await plainStore.destinationIdentity({create: true});
		await plainStore.connect();
		const listed = await plainStore.list();
		assert.ok(listed.some(item => item.name === 'trip.md'), 'Folder Sync lists existing plain Markdown notes');
		const written = await plainStore.put('new-note.md', new TextEncoder().encode('# Synced from iOS\n'), {ifAbsent: true});
		assert.ok(written.rev);
		assert.equal(readFileSync(join(dir, 'new-note.md'), 'utf8'), '# Synced from iOS\n');
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test('notes/native-store.mjs lock mutex and deletePressure contract matches RapierNotesStore.swift', async () => {
	const storeSwift = readFileSync(join(iosDir, 'RapierNotesStore.swift'), 'utf8');
	for (const requiredOp of [
		'case "prepare":',
		'case "list":',
		'case "stat":',
		'case "stat.all":',
		'case "read.begin":',
		'case "read.close":',
		'case "write.begin":',
		'case "write.commit":',
		'case "write.abort":',
		'case "remove":',
		'case "recording.begin":',
		'case "lock.acquire":',
		'case "lock.cancel":',
		'case "lock.release":',
		'case "delete.write.begin":',
		'case "delete.frame":',
		'case "delete.observe":',
		'case "delete.detach":',
		'case "delete.remove":',
		'case "seal.pending":',
		'case "locked.list":',
		'case "read.chunk":',
		'case "write.chunk":',
		'case "recording.append":',
	]) {
		assert.ok(storeSwift.includes(requiredOp), `RapierNotesStore.swift must implement ${requiredOp}`);
	}

	const held = new Map();
	const queues = new Map();
	const call = async (op, args) => {
		if (op === 'notes.store.lock.acquire') {
			if (!held.has(args.name)) {
				held.set(args.name, args.id);
				return {acquired: true};
			}
			if (args.ifAvailable) return {acquired: false};
			return await new Promise(resolve => {
				if (!queues.has(args.name)) queues.set(args.name, []);
				queues.get(args.name).push({id: args.id, resolve});
			});
		}
		if (op === 'notes.store.lock.release') {
			for (const [name, holder] of held) {
				if (holder === args.id) {
					const q = queues.get(name) || [];
					if (q.length) {
						const next = q.shift();
						held.set(name, next.id);
						next.resolve({acquired: true});
					} else {
						held.delete(name);
					}
				}
			}
			return {};
		}
		if (op === 'notes.store.lock.cancel') return {};
		throw new Error('unexpected op: ' + op);
	};
	const locks = createNativeNotesLocks({call});
	const order = [];
	const p1 = locks.request('rapier-notes:notes', {mode: 'exclusive'}, async () => {
		order.push('a-start');
		await new Promise(r => setTimeout(r, 15));
		order.push('a-end');
	});
	const p2 = locks.request('rapier-notes:notes', {mode: 'exclusive'}, async () => {
		order.push('b-start');
	});
	await Promise.all([p1, p2]);
	assert.deepEqual(order, ['a-start', 'a-end', 'b-start']);
});

test('native Notes lock: a grant that lands after the owner timer is the lease, and a wait the app cancels is refused', async () => {
	const calls = [];
	let answerLate;
	const late = createNativeNotesLocks({call: async (op, args) => {
		calls.push(op);
		if (op === 'notes.store.lock.acquire') return new Promise(resolve => { answerLate = () => resolve({acquired: true}); });
		return {};
	}});
	const abort = new AbortController();
	let ran = false;
	const granted = late.request('rapier-notes:notes', {mode: 'exclusive', signal: abort.signal}, async lock => { ran = !!lock; });
	await new Promise(r => setTimeout(r, 5));
	abort.abort();
	answerLate();
	await granted;
	assert.equal(ran, true);
	assert.deepEqual(calls, ['notes.store.lock.acquire', 'notes.store.lock.cancel', 'notes.store.lock.release']);

	let answerWait;
	const waiting = createNativeNotesLocks({call: async (op) => {
		if (op === 'notes.store.lock.acquire') return new Promise(resolve => { answerWait = resolve; });
		if (op === 'notes.store.lock.cancel') answerWait({acquired: false});
		return {};
	}});
	const second = new AbortController();
	const refused = waiting.request('rapier-notes:notes', {mode: 'exclusive', signal: second.signal}, async () => { throw new Error('must not run'); });
	await new Promise(r => setTimeout(r, 5));
	second.abort();
	await assert.rejects(refused, error => error.name === 'AbortError');
});
