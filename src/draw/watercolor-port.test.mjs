// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const portSrc = readFileSync(new URL('./watercolor-port.js', import.meta.url), 'utf8');

function port(extra = {}) {
	const listeners = new Map();
	const dispatched = [];
	const win = {
		addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
		removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn)); },
		dispatchEvent(ev) {
			dispatched.push(ev);
			for (const fn of listeners.get(ev.type) || []) fn(ev);
		},
	};
	class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
	const context = vm.createContext({
		Date, Blob, DOMException, Promise, Number, String, Object, CustomEvent,
		requestAnimationFrame: fn => { fn(); return 1; },
		...(extra.withWindow ? {window: win} : {}),
		...extra.globals,
	});
	context.globalThis = context;
	vm.runInContext(portSrc, context);
	return {port: context.RapierDocumentPort, context, win, dispatched, emit: async (type, detail) => {
		for (const fn of listeners.get(type) || []) await fn({type, detail});
	}};
}

test('a stamp is current until the painting changes, and a new painting has a new authority', () => {
	const {port: p} = port(), first = p.stamp();
	assert.equal(p.stampIsCurrent(first), true);
	assert.ok(p.authority().startsWith('watercolor:'));
	assert.equal(p.commitSplices([{pos: 0, removed: '', inserted: '<svg/>'}]), true);
	assert.equal(p.sourceText(), '<svg/>');
	assert.equal(p.stampIsCurrent(first), false, 'the painting changed under the old stamp');
	assert.equal(p.stampIsCurrent(p.stamp()), true);
});

test('a splice that does not match the source writes nothing', () => {
	const {port: p} = port();
	p.commitSplices([{pos: 0, removed: '', inserted: 'abc'}]);
	const before = p.stamp();
	assert.equal(p.commitSplices([{pos: 0, removed: 'zzz', inserted: 'x'}]), false);
	assert.equal(p.sourceText(), 'abc');
	assert.equal(p.stampIsCurrent(before), true, 'a refused change leaves the edition alone');
});

test('the file name and kind a save names are applied with the text, as a ledger delta carries them', () => {
	const {port: p} = port();
	assert.equal(p.filename(), '');
	assert.equal(p.docKind(), 'ora');
	p.commitSplices([{pos: 0, removed: '', inserted: '<svg/>'}], {metadata: {filename: {before: '', after: 'Painting.ora'}, docKind: {before: 'ora', after: 'ora'}}});
	assert.equal(p.filename(), 'Painting.ora');
	assert.deepEqual({...p.metadata()}, {filename: 'Painting.ora', docKind: 'ora'});
});

test('it has no markdown blocks, no editor history and nothing that blocks a mutation', () => {
	const {port: p} = port();
	assert.deepEqual(JSON.parse(JSON.stringify(p.blocks())), []);
	assert.equal(p.mutationBlocked(), false);
	assert.equal(p.imageRecord('b', 0), null);
	assert.equal(p.imageInsertionTarget(), null);
	assert.deepEqual(JSON.parse(JSON.stringify(p.history())), {branch: [], cursor: 0, ledger: []});
	assert.equal('undo' in p && typeof p.undo === 'function', false, 'no editor undo: Drawing keeps the painting\'s own history');
});

test('Save picks saveAs when unbound, applies binding and acknowledges receipts, then picks saveInPlace when bound', async () => {
	const calls = [], titles = [], toasts = [];
	let boundAuthority = null;
	const {port: p, win} = port({
		withWindow: true,
		globals: {
			showToast: (msg, type) => toasts.push([msg, type]),
			RapierPlatform: {
				host: {publishTitle: t => titles.push(t), publishDirty: async () => true},
				files: {
					hasWritable: auth => boundAuthority === auth,
					generation: () => 'gen-1',
					async saveAs(_blob, name, opts) {
						calls.push(['saveAs', name, opts.documentAuthority]);
						return {
							confirmed: true, verified: true, destinationName: 'Wash.svg', fileGeneration: 'gen-2',
							applyBinding() { boundAuthority = opts.documentAuthority; calls.push(['applyBinding']); },
							async acknowledge(ok) { calls.push(['ack', ok]); },
						};
					},
					async saveInPlace(_blob, name, opts) {
						calls.push(['saveInPlace', name, opts.documentAuthority]);
						return {
							confirmed: true, verified: true, destinationName: name, fileGeneration: 'gen-3',
							applyBinding() { calls.push(['applyBinding-inPlace']); },
							async acknowledge(ok) { calls.push(['ack-inPlace', ok]); },
						};
					},
				},
			},
		},
	});
	assert.equal(win.Rapier.document.authority(), p.authority(), 'window.Rapier exposes the document authority');
	p.commitSplices([{pos: 0, removed: '', inserted: '<svg/>'}]);
	const first = await p.save({returnReceipt: true});
	assert.equal(first.saved, true);
	assert.equal(p.filename(), 'Wash.svg');
	assert.deepEqual(calls.map(c => c[0]), ['saveAs', 'applyBinding', 'ack']);
	assert.equal(titles.at(-1), 'Wash.svg');
	const second = await p.save({returnReceipt: true});
	assert.equal(second.saved, true);
	assert.deepEqual(calls.slice(3).map(c => c[0]), ['saveInPlace', 'applyBinding-inPlace', 'ack-inPlace']);
	assert.equal(toasts.at(-1)[0], 'Saved Wash.svg');
});

test('terminal save error acknowledges receipt so Android does not wedge subsequent saves', async () => {
	let acked = false;
	const {port: p} = port({
		withWindow: true,
		globals: {
			RapierPlatform: {
				files: {
					hasWritable: () => false,
					async saveAs() {
						const err = Object.assign(new Error('disk full'), {
							nativeSaveTerminal: true,
							async acknowledge(ok) { acked = ok === true; },
						});
						throw err;
					},
				},
			},
		},
	});
	const res = await p.save({returnReceipt: true});
	assert.equal(res.saved, false);
	assert.equal(res.status, 'failed');
	assert.equal(acked, true);
});

test('Open admits native text SVG paintings, binds native authority, and refuses non-paintings cleanly', async () => {
	const accepted = [], cleared = [], toasts = [];
	const paintingSvg = '<svg data-rapier-draw="1"></svg>';
	let nextPick = {name: 'photo.jpg', contentType: 'image/jpeg', text: 'not-svg', nativeIntakeId: 7};
	const {port: p, dispatched} = port({
		withWindow: true,
		globals: {
			showToast: (msg, type) => toasts.push([msg, type]),
			_rapierDrawReadSVGRecipe: text => text.includes('data-rapier-draw="1"') ? {version: 1, shapes: []} : null,
			RapierPlatform: {
				host: {publishTitle: () => {}, publishDirty: async () => true, publishBackState: () => {}},
				files: {
					open: async () => nextPick,
					detach: () => {},
					acceptOpened: async arg => { accepted.push(arg); return {bound: true}; },
					clearIntake: arg => cleared.push(arg),
				},
			},
		},
	});
	p.commitSplices([{pos: 0, removed: '', inserted: 'original-canvas'}]);
	assert.equal(await p.openDocument(), false, 'photo is refused');
	assert.equal(p.sourceText(), 'original-canvas', 'active painting is untouched');
	assert.deepEqual(toasts.at(-1), ['Not a painting.', 'info']);
	assert.equal(cleared.length, 1);

	nextPick = {name: 'logo.svg', contentType: 'image/svg+xml', text: '<svg></svg>', nativeIntakeId: 8};
	assert.equal(await p.openDocument(), false, 'plain SVG without painting recipe is refused');
	assert.equal(cleared.length, 2);

	nextPick = {name: 'Sky.svg', contentType: 'image/svg+xml', text: paintingSvg, path: 'C:\\Sky.svg', documentAuthority: 'win:sky', fileGeneration: 'sha256:abc', nativeIntakeId: 9};
	assert.equal(await p.openDocument(), true, 'native text SVG painting opens');
	assert.equal(p.filename(), 'Sky.svg');
	assert.equal(p.sourceText(), paintingSvg);
	assert.equal(accepted.length, 1);
	assert.equal(accepted[0].path, 'C:\\Sky.svg');
	assert.equal(accepted[0].nativeDocumentAuthority, 'win:sky');
	assert.equal(accepted[0].nativeIntakeId, 9);
	assert.equal(accepted[0].documentAuthority, p.authority());
	assert.equal(dispatched.some(e => e.type === 'rapier:document-admitted' && e.detail.filename === 'Sky.svg'), true);
});

test('window.Rapier.shell.handleBack, file-changed missing warning, and close-requested work end-to-end', async () => {
	const toasts = [], detached = [], approved = [];
	let shellBack = false, drawBack = true, leaveAllows = true;
	const {port: p, win, emit} = port({
		withWindow: true,
		globals: {
			showToast: (msg, type) => toasts.push([msg, type]),
			_rapierShellHasOpenDialog: () => shellBack,
			_rapierShellHandleBack: () => { if (!shellBack) return false; shellBack = false; return true; },
			_rapierDrawPart: {
				backConsumes: () => drawBack,
				back: () => drawBack,
				leaveForClose: async () => leaveAllows,
			},
			RapierPlatform: {
				environment: {id: 'windows', app: 'watercolor'},
				host: {
					publishBackState: () => {},
					settlePersistence: async () => true,
					approveClose: opts => approved.push(opts),
				},
				files: {detach: async auth => detached.push(auth)},
			},
		},
	});
	shellBack = true;
	assert.equal(win.Rapier.shell.handleBack(), true, 'open dialog consumes back first');
	assert.equal(shellBack, false);
	assert.equal(win.Rapier.shell.handleBack(), true, 'draw handles back next');
	drawBack = false;
	assert.equal(win.Rapier.shell.handleBack(), false);

	await emit('rapier:file-changed', {documentAuthority: p.authority(), missing: true});
	assert.deepEqual(detached, [p.authority()]);
	assert.deepEqual(toasts.at(-1), ['File moved or deleted. Use Save to keep it.', 'warning']);

	leaveAllows = false;
	await emit('rapier:platform-close-requested', {});
	assert.equal(approved.length, 0, 'canceled leaveForClose does not approve close');
	leaveAllows = true;
	await emit('rapier:platform-close-requested', {});
	assert.deepEqual(JSON.parse(JSON.stringify(approved)), [{sealed: true}]);
});

test('a superseded pick or an earlier-painting pick never opens and releases only its own intake', async () => {
	const paintingSvg = '<svg data-rapier-draw="1"></svg>';
	const resolvers = [], cleared = [];
	const {port: p} = port({
		withWindow: true,
		globals: {
			_rapierDrawReadSVGRecipe: text => text.includes('data-rapier-draw="1"') ? {version: 1, shapes: []} : null,
			RapierPlatform: {
				host: {publishTitle: () => {}, publishDirty: async () => true, publishBackState: () => {}},
				files: {
					open: () => new Promise(resolve => resolvers.push(resolve)),
					detach: () => {},
					acceptOpened: async () => ({bound: true}),
					clearIntake: payload => cleared.push(payload === undefined ? 'all' : payload.nativeIntakeId),
				},
			},
		},
	});
	const first = p.openDocument(), second = p.openDocument();
	resolvers[1]({name: 'Second.svg', contentType: 'image/svg+xml', text: paintingSvg, nativeIntakeId: 2});
	assert.equal(await second, true);
	assert.equal(p.filename(), 'Second.svg');
	resolvers[0]({name: 'First.svg', contentType: 'image/svg+xml', text: paintingSvg, nativeIntakeId: 1});
	assert.equal(await first, false);
	assert.equal(p.filename(), 'Second.svg');
	assert.deepEqual(cleared, [2, 1]);

	const third = p.openDocument();
	await p.newDocument('Fresh.svg');
	resolvers[2]({name: 'Stale.svg', contentType: 'image/svg+xml', text: paintingSvg, nativeIntakeId: 7});
	assert.equal(await third, false);
	assert.equal(p.filename(), 'Fresh.svg');
	assert.deepEqual(cleared, [2, 1, 7]);

	const fourth = p.openDocument();
	resolvers[3](null);
	assert.equal(await fourth, false);
	assert.deepEqual(cleared, [2, 1, 7]);
});

function makeMemoryIDB() {
	const stores = new Map();
	const makeReq = run => {
		const req = {result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null};
		queueMicrotask(() => {
			try { run(req); } catch (err) { req.error = err; req.onerror?.({target: req}); }
		});
		return req;
	};
	return {
		stores,
		open(name) {
			return makeReq(req => {
				let dbStores = stores.get(name);
				const needsUpgrade = !dbStores;
				if (!dbStores) { dbStores = new Map(); stores.set(name, dbStores); }
				const db = {
					objectStoreNames: {contains: s => dbStores.has(s)},
					createObjectStore: s => { if (!dbStores.has(s)) dbStores.set(s, new Map()); },
					close() {},
					transaction(storeName) {
						const map = dbStores.get(storeName) || new Map();
						dbStores.set(storeName, map);
						const tx = {
							oncomplete: null, onerror: null, onabort: null,
							objectStore: () => ({
								get: k => makeReq(r => { r.result = map.has(k) ? structuredClone(map.get(k)) : undefined; r.onsuccess?.({target: r}); queueMicrotask(() => tx.oncomplete?.()); }),
								put: (v, k) => makeReq(r => { map.set(k, structuredClone(v)); r.result = k; r.onsuccess?.({target: r}); queueMicrotask(() => tx.oncomplete?.()); }),
								delete: k => makeReq(r => { map.delete(k); r.onsuccess?.({target: r}); queueMicrotask(() => tx.oncomplete?.()); }),
							}),
						};
						return tx;
					},
				};
				req.result = db;
				if (needsUpgrade) req.onupgradeneeded?.({target: req});
				req.onsuccess?.({target: req});
			});
		},
	};
}

function portEnv(overrides = {}) {
	const listeners = new Map();
	const dispatched = [];
	const toasts = [];
	const idb = overrides.indexedDB || makeMemoryIDB();
	const windowObj = {
		addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
		dispatchEvent(evt) {
			dispatched.push(evt);
			for (const fn of listeners.get(evt.type) || []) fn(evt);
			return true;
		},
	};
	const context = vm.createContext({
		Date,
		Blob,
		DOMException,
		Promise,
		Number,
		String,
		Object,
		CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
		window: windowObj,
		indexedDB: idb,
		showToast: (msg, type) => toasts.push({msg, type}),
		RapierDrawCore: {
			_rapierDrawReadRecipeFromSVGText: text => String(text || '').includes('rapier:draw') ? {version: 1, shapes: []} : null,
		},
		RapierPlatform: overrides.RapierPlatform || {files: {}},
		...overrides,
	});
	context.globalThis = context;
	vm.runInContext(readFileSync(new URL('./watercolor-port.js', import.meta.url), 'utf8'), context);
	return {port: context.RapierDocumentPort, context, windowObj, dispatched, toasts, idb};
}

const VALID_PAINTING_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><metadata id="rapier:draw">{"v":1}</metadata></svg>';
const PLAIN_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="8"/></svg>';

test('save uses saveAs when unbound, saveInPlace once bound, acknowledges receipt, and persists for relaunch', async () => {
	const calls = [];
	let boundAuthority = '';
	let acked = 0;
	const order = [];
	const idb = makeMemoryIDB();
	const files = {
		hasWritable: auth => !!boundAuthority && auth === boundAuthority,
		generation: () => 'gen-1',
		saveAs: async (_blob, name, opts) => {
			calls.push({op: 'saveAs', name, purpose: opts.purpose, authority: opts.documentAuthority});
			return {
				confirmed: true, verified: true, destinationName: name, fileGeneration: 'g1',
				applyBinding: () => { order.push('applyBinding'); boundAuthority = opts.documentAuthority; },
				acknowledge: async () => { order.push('acknowledge'); acked++; },
			};
		},
		saveInPlace: async (_blob, name, opts) => {
			calls.push({op: 'saveInPlace', name, purpose: opts.purpose, authority: opts.documentAuthority});
			return {
				confirmed: true, verified: true, destinationName: name, fileGeneration: 'g2',
				applyBinding: () => { order.push('applyBinding'); },
				acknowledge: async () => { order.push('acknowledge'); acked++; },
			};
		},
		detach: async () => { boundAuthority = ''; },
	};
	const {port: p, toasts} = portEnv({indexedDB: idb, RapierPlatform: {files}});
	p.commitSplices([{pos: 0, removed: '', inserted: VALID_PAINTING_SVG}], {metadata: {filename: {before: '', after: 'Painting.svg'}}});

	const first = await p.save({returnReceipt: true});
	assert.equal(first.saved, true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].op, 'saveAs', 'first unbound save must call saveAs, never saveInPlace');
	assert.deepEqual(order.slice(0, 2), ['applyBinding', 'acknowledge'], 'applyBinding runs before acknowledge clears save intent');
	assert.equal(acked, 1, 'save acknowledges confirmed receipt');
	assert.equal(toasts.at(-1)?.msg, 'Saved Painting.svg');

	const platformSrc = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
	const authStart = platformSrc.indexOf('function _engineDocumentAuthority()');
	const authEnd = platformSrc.indexOf('\n\tfunction _engineOwnsDocumentAuthority(', authStart);
	assert.match(platformSrc.slice(authStart, authEnd), /RapierDocumentPort/, 'shell/platform.js _engineDocumentAuthority reads RapierDocumentPort on strict Watercolor');

	const second = await p.save({returnReceipt: true});
	assert.equal(second.saved, true);
	assert.equal(calls.length, 2);
	assert.equal(calls[1].op, 'saveInPlace', 'second save on bound file calls saveInPlace');
	assert.equal(acked, 2);

	const relaunched = portEnv({indexedDB: idb, RapierPlatform: {files: {currentAuthority: () => ''}}});
	await relaunched.port.restoreBoot();
	assert.equal(relaunched.port.filename(), 'Painting.svg');
	assert.equal(relaunched.port.sourceText(), VALID_PAINTING_SVG);

	await relaunched.port.newDocument();
	assert.equal(relaunched.port.filename(), '');
	const afterNew = portEnv({indexedDB: idb, RapierPlatform: {files: {currentAuthority: () => ''}}});
	await afterNew.port.restoreBoot();
	assert.equal(afterNew.port.filename(), '');
	assert.equal(afterNew.port.sourceText(), '');
});

test('openDocument and rapier:platform-open admit iOS text-mode SVG paintings, bind them, and refuse non-paintings cleanly', async () => {
	const accepted = [];
	const cleared = [];
	const detached = [];
	let nextPick = null;
	const files = {
		open: async () => nextPick,
		acceptOpened: async payload => { accepted.push(payload); return {bound: true}; },
		clearIntake: payload => { cleared.push(payload); },
		detach: async auth => { detached.push(auth); },
	};
	const {port: p, windowObj, dispatched, toasts} = portEnv({RapierPlatform: {files}});

	nextPick = {name: 'Painting.svg', text: VALID_PAINTING_SVG, path: '/docs/Painting.svg', nativeIntakeId: 7, fileGeneration: 'fg-7'};
	assert.equal(await p.openDocument(), true, 'iOS text-mode SVG painting must open');
	assert.equal(p.filename(), 'Painting.svg');
	assert.equal(p.sourceText(), VALID_PAINTING_SVG);
	assert.equal(accepted.length, 1, 'native opened file is bound via acceptOpened');
	assert.equal(accepted[0].path, '/docs/Painting.svg');
	assert.equal(accepted[0].documentAuthority, p.authority());
	assert.equal(cleared.length, 1, 'native intake is cleared after open');
	assert.equal(dispatched.filter(e => e.type === 'rapier:document-admitted').length, 1);

	const authBeforeRefusal = p.authority();
	const detachedBefore = detached.length;
	nextPick = {name: 'Painting.png', blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {type: 'image/png'}), nativeIntakeId: 8};
	assert.equal(await p.openDocument(), false, 'PNG must be refused');
	assert.equal(p.authority(), authBeforeRefusal, 'refused PNG leaves current authority untouched');
	assert.equal(p.filename(), 'Painting.svg', 'refused PNG leaves current filename untouched');
	assert.equal(p.sourceText(), VALID_PAINTING_SVG, 'refused PNG leaves current source untouched');
	assert.equal(detached.length, detachedBefore, 'refused PNG must not detach bound painting');
	assert.equal(toasts.at(-1)?.msg, 'Not a painting.');
	assert.equal(cleared.length, 2, 'refused PNG intake is cleared');

	windowObj.dispatchEvent({type: 'rapier:platform-open', detail: {name: 'logo.svg', text: PLAIN_SVG, purpose: 'external', nativeIntakeId: 9}});
	await new Promise(r => setTimeout(r, 10));
	assert.equal(p.filename(), 'Painting.svg', 'plain SVG must not replace open painting');
	assert.equal(toasts.filter(t => t.msg === 'Not a painting.').length, 2);

	const otherSvg = VALID_PAINTING_SVG.replace('"v":1', '"v":2');
	windowObj.dispatchEvent({type: 'rapier:platform-open', detail: {name: 'Other.svg', blob: new Blob([otherSvg], {type: 'image/svg+xml'}), purpose: 'external', nativeIntakeId: 10}});
	await new Promise(r => setTimeout(r, 10));
	assert.equal(p.filename(), 'Other.svg', 'valid painting delivered via rapier:platform-open opens');
	assert.equal(p.sourceText(), otherSvg);
	assert.equal(dispatched.filter(e => e.type === 'rapier:document-admitted').length, 2);
});

test('restoreBoot reads bound iOS document preserving its authority, and handles valid vs refused pending boot intake', async () => {
	const readCalls = [];
	const cleared = [];
	const boundAuth = 'watercolor:persisted-ios-1';
	const files = {
		hasPendingBoot: () => false,
		currentAuthority: () => boundAuth,
		readCurrent: async auth => {
			readCalls.push(auth);
			return {name: 'Painting.svg', text: VALID_PAINTING_SVG, nativeIntakeId: 21};
		},
		clearIntake: payload => cleared.push(payload),
	};
	const {port: p} = portEnv({RapierPlatform: {files}});
	const consumed = await p.restoreBoot();
	assert.equal(consumed, false);
	assert.deepEqual(readCalls, [boundAuth]);
	assert.equal(p.authority(), boundAuth, 'bound iOS authority is preserved across relaunch so next Save stays in place');
	assert.equal(p.filename(), 'Painting.svg');
	assert.equal(p.sourceText(), VALID_PAINTING_SVG);
	assert.equal(cleared.length, 1);

	const bootValid = portEnv({
		RapierPlatform: {
			files: {
				hasPendingBoot: () => true,
				takeBoot: async () => ({kind: 'document', file: {name: 'Opened.svg', text: VALID_PAINTING_SVG, path: '/docs/Opened.svg', nativeIntakeId: 22}}),
				acceptOpened: async () => ({bound: true}),
				clearIntake: () => {},
				detach: async () => {},
			},
		},
	});
	assert.equal(await bootValid.port.restoreBoot(), true);
	assert.equal(bootValid.port.filename(), 'Opened.svg');

	const bootInvalid = portEnv({
		RapierPlatform: {
			files: {
				hasPendingBoot: () => true,
				takeBoot: async () => ({kind: 'document', file: {name: 'logo.svg', text: PLAIN_SVG, nativeIntakeId: 23}}),
				currentAuthority: () => '',
			},
		},
	});
	assert.equal(await bootInvalid.port.restoreBoot(), false);
	assert.equal(bootInvalid.port.filename(), '');
});

test('watercolor-start awaits platform ready and drawing, restores boot painting, marks bootstrap complete, publishes boot facts, and finishes boot', async () => {
	const order = [];
	let resolveReady, resolveDrawing;
	const bootstrapRuntime = {complete: false};
	const context = vm.createContext({
		Promise, setTimeout, queueMicrotask, console,
		document: {readyState: 'complete', body: {classList: {add: c => order.push('class:' + c)}}},
		_rapierBootstrapRuntime: bootstrapRuntime,
		_rapierPublishBootFacts: () => order.push('publishBootFacts'),
		RapierParts: {need: id => { order.push('parts:' + id); return new Promise(r => { resolveDrawing = r; }); }},
		RapierDocumentPort: {restoreBoot: async () => { order.push('restoreBoot'); return true; }},
		RapierPlatform: {
			environment: {ready: () => { order.push('envReady'); return new Promise(r => { resolveReady = r; }); }},
			files: {finishBoot: arg => order.push('finishBoot:' + Boolean(arg?.documentConsumed))},
		},
	});
	context.globalThis = context;
	vm.runInContext(readFileSync(new URL('./watercolor-start.js', import.meta.url), 'utf8'), context);
	await new Promise(r => setTimeout(r, 10));
	assert.equal(order.includes('publishBootFacts'), false, 'must not publish boot facts before ready and drawing settle');
	resolveReady();
	resolveDrawing();
	await new Promise(r => setTimeout(r, 20));
	assert.equal(bootstrapRuntime.complete, true, 'must mark _rapierBootstrapRuntime.complete = true');
	assert.ok(order.indexOf('restoreBoot') > order.indexOf('parts:drawing'), 'restoreBoot waits for drawing part');
	assert.ok(order.indexOf('publishBootFacts') > order.indexOf('restoreBoot'), 'publishBootFacts runs after restoreBoot');
	assert.ok(order.indexOf('finishBoot:true') > order.indexOf('publishBootFacts'), 'finishBoot runs after publishBootFacts with documentConsumed');
});

test('watercolor-shell routes actionless native notices to _rapierDrawNativeNoticeShow and watercolor-codec exposes RapierEmbeddedImages', () => {
	const nativeNotices = [];
	const appended = [];
	const makeEl = tag => ({
		tagName: tag.toUpperCase(), style: {}, children: [],
		setAttribute() {}, querySelectorAll: () => [],
		append(...nodes) { this.children.push(...nodes); appended.push(...nodes); },
		remove() {},
	});
	const context = vm.createContext({
		console, Promise, Map, Set, URL, Blob, Uint8Array, setTimeout, clearTimeout,
		location: {protocol: 'https:'},
		document: {
			body: makeEl('body'),
			getElementById: () => null,
			createElement: makeEl,
		},
		Image: class FakeImage { set src(_) { queueMicrotask(() => this.onerror?.()); } },
		RapierPlatform: {environment: {chrome: 'native'}},
		_rapierDrawNativeNoticeShow: msg => { nativeNotices.push(msg); return true; },
	});
	context.globalThis = context;
	context.window = context;
	vm.runInContext(readFileSync(new URL('./watercolor-codec.js', import.meta.url), 'utf8'), context);
	vm.runInContext(readFileSync(new URL('./watercolor-shell.js', import.meta.url), 'utf8'), context);

	context.showToast('Not a painting.', 'info');
	assert.deepEqual(nativeNotices, ['Not a painting.'], 'native chrome routes plain notices to _rapierDrawNativeNoticeShow');
	assert.equal(appended.length, 0, 'native chrome does not build an HTML toast behind native trays');

	assert.equal(typeof context.RapierEmbeddedImages?.codec, 'function', 'strict codec provides RapierEmbeddedImages.codec');
	assert.equal(typeof context.RapierEmbeddedImages?.provideModuleFiles, 'function', 'strict codec provides provideModuleFiles for jxlcomplete');
	assert.equal(typeof context.RapierEmbeddedImages?.jxlDisplayable, 'function');
	assert.equal(typeof context.RapierEmbeddedImages?.whenJxlDisplayKnown, 'function');
	assert.equal(typeof context.RapierEmbeddedImages?.nativeImage, 'function');
});
