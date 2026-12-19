import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import markdownit from '../agent/vendor/markdownit.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {RAPIER_MARKDOWN_SPEC, applyMarkdownSpec, installMarkdownMath, splitOpeningFrontmatter} from '../agent/markdown-spec.mjs';
import {configureParser, configuredMarkdownParser, installMarkdownImages} from '../spec/md-assets.mjs';
import {buildSearchIndex, beginSearchIndex, stepSearchIndex, search, confirmSearch, installSearchWorker} from './search.mjs';
import {runTrash, markTrashed} from './trash.mjs';
import {manifestName} from './history.mjs';
import {exactBytes, sha256} from './integrity.mjs';
import {createIndexedDbByteStore} from './idb-store.mjs';
import {createFolder} from './folder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeMemoryIdbStore(seed = new Map(), onRead = null) {
	const data = structuredClone(seed);
	const namedError = (name, message = name) => Object.assign(new Error(message), {name});
	const db = {
		objectStoreNames: {contains: name => name === 'bytes'},
		close() {},
		transaction(table, mode) {
			const view = structuredClone(data);
			const tx = {error: null};
			let pending = 0, ended = false;
			const finish = () => {
				if (pending || ended) return;
				ended = true;
				if (mode === 'readwrite') {
					data.clear();
					for (const [k, v] of view) data.set(k, v);
				}
				tx.oncomplete?.();
			};
			const issue = work => {
				const req = {};
				pending++;
				queueMicrotask(() => {
					if (!ended) {
						try { req.result = structuredClone(work()); req.onsuccess?.(); }
						catch (err) { req.error = err; ended = true; tx.error = err; queueMicrotask(() => tx.onabort?.()); }
					}
					pending--;
					queueMicrotask(finish);
				});
				return req;
			};
			const os = {
				get: key => issue(() => {
					if (onRead) onRead(key);
					return view.get(key);
				}),
				getAllKeys: () => issue(() => [...view.keys()].sort()),
				put: (val, key) => issue(() => { view.set(key, structuredClone(val)); return key; }),
				add: (val, key) => issue(() => {
					if (view.has(key)) throw namedError('ConstraintError');
					view.set(key, structuredClone(val));
					return key;
				}),
				delete: key => issue(() => { view.delete(key); }),
				openKeyCursor: () => {
					const keys = [...view.keys()].sort();
					let at = 0;
					const req = {};
					pending++;
					const step = target => {
						if (target !== undefined) while (at < keys.length && keys[at] < target) at++;
						queueMicrotask(() => {
							if (ended) return;
							let more = false;
							req.result = at < keys.length ? {key: keys[at], continue(next) { more = true; at++; step(next); }} : null;
							req.onsuccess?.();
							if (!more) { pending--; queueMicrotask(finish); }
						});
					};
					step();
					return req;
				},
			};
			tx.objectStore = () => os;
			queueMicrotask(finish);
			return tx;
		},
	};
	const factory = {
		open() {
			const req = {};
			queueMicrotask(() => { req.result = db; req.onsuccess?.(); });
			return req;
		},
	};
	return {
		data,
		store: createIndexedDbByteStore({database: 'notes-scale-pressure-test', factory}),
	};
}

test('search passes acquire at most one markdown parser per pass', () => {
	const prevConfigured = configuredMarkdownParser();
	const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'markdownit');
	let acquisitions = 0;
	const realParser = applyMarkdownSpec(markdownit(RAPIER_MARKDOWN_SPEC.options), markdownPlugins);
	installMarkdownMath(realParser, RAPIER_MARKDOWN_SPEC.rules.mathBlock);
	installMarkdownImages(realParser);
	configureParser(realParser, splitOpeningFrontmatter);
	const factory = opts => {
		const p = applyMarkdownSpec(markdownit({...RAPIER_MARKDOWN_SPEC.options, ...opts}), markdownPlugins);
		installMarkdownMath(p, RAPIER_MARKDOWN_SPEC.rules.mathBlock);
		installMarkdownImages(p);
		return p;
	};
	try {
		configureParser(null, splitOpeningFrontmatter);
		Object.defineProperty(globalThis, 'markdownit', {
			configurable: true,
			get() {
				acquisitions += 1;
				return factory;
			},
		});
		const texts = new Map();
		const notesMeta = {};
		for (let i = 0; i < 120; i += 1) {
			const file = `Task-${i}.md`;
			notesMeta[file] = {id: `dev:${i + 1}`, order: String(i)};
			texts.set(file, `---\ntags:\n  - scale\n---\n# Task ${i}\n- [ ] open item ${i}\n- [x] closed item ${i}\nexact phrase check ${i}\n`);
		}
		acquisitions = 0;
		const built = buildSearchIndex(texts, {notes: notesMeta, sections: []});
		assert.equal(acquisitions, 1);
		const todoAns = search(built, 'is:todo', {limit: 200});
		const todoList = todoAns.results || todoAns.rows || [];
		assert.equal(todoList.length, 120);

		acquisitions = 0;
		let state = beginSearchIndex(texts, {notes: notesMeta, sections: []});
		while (!state.done) {
			state = stepSearchIndex(state, {notes: 40});
		}
		assert.equal(acquisitions, 1);

		acquisitions = 0;
		const phraseAns = search(built, '"exact phrase"', {limit: 200});
		assert.equal(phraseAns.confirm.length, 120);
		const batchA = new Map([...texts.entries()].slice(0, 60));
		const batchB = new Map([...texts.entries()].slice(60));
		const mid = confirmSearch(phraseAns, batchA);
		const finalAns = confirmSearch(mid, batchB);
		assert.equal(acquisitions, 1);
		const confirmedList = finalAns.results || finalAns.rows || [];
		assert.equal(confirmedList.length, 120);
	} finally {
		if (prevDesc) Object.defineProperty(globalThis, 'markdownit', prevDesc);
		else delete globalThis.markdownit;
		configureParser(prevConfigured || realParser, splitOpeningFrontmatter);
	}
});

test('search worker installs without global markdownit and library worker starts without _rapierParseRuntime.markdownSource', async () => {
	const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'markdownit');
	try {
		delete globalThis.markdownit;
		let handler = null;
		const posted = [];
		const scope = {
			addEventListener(type, fn) {
				if (type === 'message') handler = fn;
			},
			postMessage(msg) {
				posted.push(msg);
			},
		};
		installSearchWorker(scope);
		assert.equal(typeof handler, 'function');

		const libSrc = await readFile(path.join(__dirname, 'library.js'), 'utf8');
		const start = libSrc.indexOf('function _rapierNotesLibraryWorker()');
		assert.ok(start >= 0);
		let depth = 0, end = start, opened = false;
		for (let i = start; i < libSrc.length; i += 1) {
			if (libSrc[i] === '{') { depth += 1; opened = true; }
			else if (libSrc[i] === '}') {
				depth -= 1;
				if (opened && depth === 0) { end = i + 1; break; }
			}
		}
		const fnSource = libSrc.slice(start, end);
		const ctx = {
			Worker: function Worker() {},
			_rapierParseRuntime: {},
			_rapierNotesSearchModule: () => ({workerSource: () => 'worker-code'}),
			RapierWorkerExecution: {createWorkerExecution: cfg => cfg},
		};
		ctx.globalThis = ctx;
		vm.runInNewContext(fnSource, ctx);
		const created = ctx._rapierNotesLibraryWorker();
		assert.equal(created.name, 'rapier-notes-search');
		assert.equal(typeof created.source, 'function');
		assert.equal(created.source(), 'worker-code');
	} finally {
		if (prevDesc) Object.defineProperty(globalThis, 'markdownit', prevDesc);
	}
});

test('trash expiry reads no other note manifest more than once per pass and preserves every referenced history object', async () => {
	const now = 1_750_000_000_000;
	const expiredAt = now - 9 * 86_400_000;
	const sharedActiveHash = '1'.repeat(64);
	const corruptSurvivorHash = '2'.repeat(64);
	const keptOpenHash = '3'.repeat(64);
	const revivedHash = '4'.repeat(64);
	const syncHash = '5'.repeat(64);
	const coDeletedHash = '6'.repeat(64);

	const runStandardMode = async () => {
		const data = new Map();
		let index = {notes: {}, sections: [], folderDeviceId: 'dev', noteCounters: {dev: 100}};

		for (let i = 1; i <= 12; i += 1) {
			const file = `Active-${i}.md`;
			const id = `dev:${i}`;
			const bytes = exactBytes(`# Active ${i}\n`);
			const digest = await sha256(bytes);
			index.notes[file] = {id, order: `a${i}`, revision: 'sha256:' + digest};
			data.set(file, bytes);
			const mPath = 'history/' + manifestName(id);
			if (i === 1) data.set(mPath, exactBytes(JSON.stringify({version: 2, objects: [sharedActiveHash]})));
			else if (i === 2) data.set(mPath, exactBytes('corrupt non-json survivor still spells ' + corruptSurvivorHash));
			else data.set(mPath, exactBytes(JSON.stringify({version: 2, canonical: true})));
		}

		const keptFile = 'KeptOpen.md';
		const keptBytes = exactBytes('# Kept Open\n');
		const keptDigest = await sha256(keptBytes);
		index.notes[keptFile] = {id: 'dev:20', order: 'k'};
		data.set(keptFile, keptBytes);
		data.set('history/' + manifestName('dev:20'), exactBytes(JSON.stringify({version: 2, objects: [keptOpenHash]})));
		index = markTrashed(index, keptFile, {digest: keptDigest, now: expiredAt});

		const revivedFile = 'Revived.md';
		const origRevivedBytes = exactBytes('# Before Edit\n');
		const origRevivedDigest = await sha256(origRevivedBytes);
		index.notes[revivedFile] = {id: 'dev:21', order: 'r'};
		data.set(revivedFile, exactBytes('# Edited On Disk After Trashing\n'));
		data.set('history/' + manifestName('dev:21'), exactBytes(JSON.stringify({version: 2, objects: [revivedHash]})));
		index = markTrashed(index, revivedFile, {digest: origRevivedDigest, now: expiredAt});

		const privateHashes = [];
		const expiredManifestPaths = new Set();
		for (let i = 0; i < 22; i += 1) {
			const file = `Expired-${i}.md`;
			const id = `dev:${30 + i}`;
			const priv = 'f0' + i.toString(16).padStart(62, '0');
			privateHashes.push(priv);
			const bytes = exactBytes(`# Expired ${i}\n`);
			const digest = await sha256(bytes);
			index.notes[file] = {id, order: `z${i}`};
			data.set(file, bytes);
			const mPath = 'history/' + manifestName(id);
			expiredManifestPaths.add(mPath);
			const refs = [priv, sharedActiveHash, corruptSurvivorHash, keptOpenHash, revivedHash, syncHash];
			if (i === 0 || i === 21) refs.push(coDeletedHash);
			data.set(mPath, exactBytes(JSON.stringify({version: 2, objects: refs})));
			data.set('history/texts/' + priv, exactBytes(`private-${i}`));
			index = markTrashed(index, file, {digest, now: expiredAt});
		}

		for (const h of [sharedActiveHash, corruptSurvivorHash, keptOpenHash, revivedHash, syncHash, coDeletedHash]) {
			data.set('history/texts/' + h, exactBytes(`protected-${h}`));
		}
		data.set('.rapier-sync.json', exactBytes(JSON.stringify({v: 1, head: {_key: syncHash}})));

		const manifestReads = new Map();
		let coDeletedPresentAfterFirstErase = false;
		const firstExpiredManifest = 'history/' + manifestName('dev:30');
		const store = {
			async read(p) {
				if (p.startsWith('history/manifests/')) {
					manifestReads.set(p, (manifestReads.get(p) || 0) + 1);
				}
				return data.get(p) ?? null;
			},
			async list(folder) {
				return [...data.keys()].filter(p => p.startsWith(folder + '/')).map(p => p.slice(folder.length + 1));
			},
			async remove(p) {
				data.delete(p);
				if (p === firstExpiredManifest) {
					coDeletedPresentAfterFirstErase = data.has('history/texts/' + coDeletedHash);
				}
			},
			async removeThumbnails() {},
		};

		const out = await runTrash({
			store,
			index,
			now,
			deviceId: 'dev',
			clock: () => now,
			keep: file => file === keptFile,
			commitIndex: async next => ({index: next}),
		});

		for (let i = 1; i <= 12; i += 1) {
			const p = 'history/' + manifestName(`dev:${i}`);
			const c = manifestReads.get(p) || 0;
			assert.ok(c <= 1, `other manifest ${p} was read ${c} times in one pass (mode=standard)`);
		}
		assert.equal(out.deleted.length, 22);
		assert.deepEqual(out.revived, [revivedFile]);
		assert.ok(data.has(keptFile));
		assert.ok(coDeletedPresentAfterFirstErase);
		assert.ok(data.has('history/texts/' + sharedActiveHash));
		assert.ok(data.has('history/texts/' + corruptSurvivorHash));
		assert.ok(data.has('history/texts/' + keptOpenHash));
		assert.ok(data.has('history/texts/' + revivedHash));
		assert.ok(data.has('history/texts/' + syncHash));
		assert.equal(data.has('history/texts/' + coDeletedHash), false);
		for (const priv of privateHashes) {
			assert.equal(data.has('history/texts/' + priv), false);
		}
	};

	const runPressureMode = async () => {
		const manifestReads = new Map();
		const {store, data} = makeMemoryIdbStore(new Map(), key => {
			if (typeof key === 'string' && key.startsWith('history/manifests/')) {
				manifestReads.set(key, (manifestReads.get(key) || 0) + 1);
			}
		});
		let clockNow = expiredAt;
		const folder = createFolder({store, shared: false, clock: () => clockNow, namespace: () => 'dev'});
		const activeNotes = [];
		for (let i = 1; i <= 8; i += 1) {
			activeNotes.push(await folder.create(`# Survivor ${i}\n`, `Survivor-${i}.md`));
		}
		const expiredNotes = [];
		for (let i = 0; i < 6; i += 1) {
			const created = await folder.create(`# PressureExpired ${i}\n`, `PressureExpired-${i}.md`);
			expiredNotes.push(created);
		}
		await folder.mark(expiredNotes.map(n => n.file));

		const privateHashes = [];
		data.set('history/' + manifestName(activeNotes[0].id), exactBytes(JSON.stringify({version: 2, objects: [sharedActiveHash]})));
		data.set('history/texts/' + sharedActiveHash, exactBytes('shared-pressure'));
		for (let i = 0; i < expiredNotes.length; i += 1) {
			const priv = 'e0' + i.toString(16).padStart(62, '0');
			privateHashes.push(priv);
			data.set('history/' + manifestName(expiredNotes[i].id), exactBytes(JSON.stringify({version: 2, objects: [priv, sharedActiveHash]})));
			data.set('history/texts/' + priv, exactBytes(`priv-pressure-${i}`));
		}

		manifestReads.clear();
		clockNow = now;
		const res = await folder.trash({mode: 'expiry'});
		assert.equal(res.result.deleted.length, 6);
		for (const surv of activeNotes) {
			const p = 'history/' + manifestName(surv.id);
			const c = manifestReads.get(p) || 0;
			assert.ok(c <= 1, `other manifest ${p} was read ${c} times in one pass (mode=pressure)`);
		}
		assert.ok(data.has('history/texts/' + sharedActiveHash));
		for (const priv of privateHashes) {
			assert.equal(data.has('history/texts/' + priv), false);
		}
	};

	await runStandardMode();
	await runPressureMode();
});
