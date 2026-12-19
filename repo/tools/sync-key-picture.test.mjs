// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import markdownit from '../agent/vendor/markdownit.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {RAPIER_MARKDOWN_SPEC, applyMarkdownSpec, installMarkdownMath, splitOpeningFrontmatter} from '../agent/markdown-spec.mjs';
import {
	configureParser,
	installMarkdownImages,
	createAsset,
	appendAssetText,
} from '../images/assets.mjs';
import {replaceLedgerText} from '../kit/ledger/format.mjs';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {readReplicaCheckpoint} from '../notes/sync-replica.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const parser = applyMarkdownSpec(markdownit(RAPIER_MARKDOWN_SPEC.options), markdownPlugins);
installMarkdownMath(parser, RAPIER_MARKDOWN_SPEC.rules.mathBlock);
installMarkdownImages(parser);
configureParser(parser, splitOpeningFrontmatter);

function extractDeclarations(source, names) {
	const found = new Map();
	const walk = (node, kind = null) => {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'VariableDeclaration') {
			for (const row of node.declarations) walk(row, node.kind);
			return;
		}
		const name = node.type === 'FunctionDeclaration' ? node.id?.name
			: node.type === 'VariableDeclarator' ? node.id?.name : null;
		if (name) {
			found.set(name, found.has(name) ? null : (node.type === 'VariableDeclarator' ? (kind || 'const') + ' ' : '') + source.slice(node.start, node.end) + '\n');
		}
		for (const [key, value] of Object.entries(node)) {
			if (['loc', 'start', 'end'].includes(key)) continue;
			if (Array.isArray(value)) value.forEach(child => walk(child, kind));
			else if (value && typeof value === 'object') walk(value, kind);
		}
	};
	walk(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}));
	return names.map(name => {
		const code = found.get(name);
		if (!code) throw new Error('Missing or ambiguous declaration: ' + name);
		return code;
	}).join('\n');
}

const notesSource = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
const notesProgram = extractDeclarations(notesSource, [
	'_rapierNotesSave',
	'_rapierNotesTake',
	'_rapierNotesDocumentBound',
	'_rapierNotesCopyIndex',
	'_rapierNotesIsLocked',
	'_rapierNotesLock',
	'_rapierNotesAutosave',
	'_rapierNotesAutosaveNow',
	'_rapierNotesFlush',
]);
const sheetProgram = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP476DwH4QZYAwAVYoJeQXE9TAAAAAASUVORK5CYII=';
const PNG_BYTES = Uint8Array.from(Buffer.from(PNG_BASE64, 'base64'));
const BOUNDARIES = ['start_guard_reached', 'saved_connection_guard_reached', 'key_state_guard_reached', 'post_flush_guard_reached'];

class Element {
	constructor(tag) {
		Object.assign(this, {
			tagName: tag.toUpperCase(),
			children: [],
			listeners: {},
			attributes: {},
			dataset: {},
			style: {},
			className: '',
			value: '',
			own: '',
			disabled: false,
		});
	}
	set textContent(value) { this.own = String(value); this.children = []; }
	get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(key, value) { this.attributes[key] = String(value); }
	toggleAttribute(key, force) {
		const next = force === undefined ? !(key in this.attributes) : !!force;
		if (next) this.attributes[key] = ''; else delete this.attributes[key];
		return next;
	}
	addEventListener(key, fn) { (this.listeners[key] ||= []).push(fn); }
	click() {
		if (this.disabled) return;
		for (const fn of this.listeners.click || []) fn({target: this});
	}
	focus() {}
	querySelectorAll(selector) {
		const found = [];
		const match = el => selector.split(',').some(part => {
			const parsed = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			assert(parsed, 'unsupported DOM selector: ' + part);
			return (!parsed[1] || el.tagName === parsed[1].toUpperCase()) &&
				(!parsed[2] || el.className.split(/\s+/).includes(parsed[2])) &&
				(!parsed[3] || el.type === parsed[3]);
		});
		const walk = el => { for (const child of el.children) { if (match(child)) found.push(child); walk(child); } };
		walk(this);
		return found;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function latch() {
	let resolve;
	const promise = new Promise(done => { resolve = done; });
	return {promise, resolve};
}

async function createKeyPictureRig(provider, {diskDelayMs = 0, settleTicks = 0, configure} = {}) {
	const runId = '0123456789abcdef01234567';
	const place = 'Sync-proof-' + runId;
	const file = place + '.md';
	const seed = '# Sync proof\n\n' + runId + '\n\nBrowser A: base.\n\nBrowser B: base.\n';
	const world = otherWorld();
	const row = owned('sync-key-picture-' + provider + '-' + crypto.randomUUID());
	row.folder.store.removeThumbnails = async () => {};
	if (diskDelayMs > 0) row.hook(() => new Promise(done => setTimeout(done, diskDelayMs)));
	if (configure) configure(row);

	const devices = new Map();
	const deviceStorage = scope => {
		if (!devices.has(scope)) devices.set(scope, memoryDevice());
		return devices.get(scope);
	};

	const controls = {read: null, settle: null};
	let keyOwner = null;

	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: true,
		createDeviceStorage: ({scope}) => deviceStorage(scope),
		createPlainRelay: () => (...args) => world.fetch(...args),
		readSyncState(...args) {
			if (!controls.read) return Api.readSyncState(...args);
			const heldRead = controls.read;
			controls.read = null;
			return (async () => {
				const state = await Api.readSyncState(...args);
				heldRead.entered.resolve();
				await heldRead.release.promise;
				return state;
			})();
		},
		createPlainKeySession(options) {
			keyOwner = Api.createPlainKeySession(options);
			return keyOwner;
		},
	};

	let sourceText = seed;
	let currentLedger = null;
	let generation = 1;
	const identity = {authority: 'doc', epoch: 1};
	const stamp = {doc: 1};
	const initialIndex = (await row.folder.read()).index;
	const state = {
		current: null,
		currentProof: null,
		savedReceipt: null,
		savedGen: -1,
		untitled: new Set(),
		titles: new Map(),
		texts: new Map(),
		index: initialIndex,
		indexBase: structuredClone(initialIndex),
		attempted: new Map(),
		attemptedLedger: new Map(),
		captured: new Set(),
		selected: new Set(),
		thumbQueue: [],
		locking: false,
	};
	const store = {
		folder: row.folder,
		bytes: row.folder.store,
		kind: async () => 'persistent',
		read: async name => row.text(name),
		settle: async () => {
			if (controls.settle) await controls.settle();
			await row.folder.settle();
			for (let i = 0; i < settleTicks; i++) await Promise.resolve();
		},
	};

	const overlay = new Element('div');
	const body = new Element('div');
	const close = new Element('button');
	body.className = 'notes-sync-body';
	close.className = 'notes-sync-close';
	overlay.append(body, close);
	const timers = new Map();
	let timerId = 0;

	const context = vm.createContext({
		console,
		crypto,
		structuredClone,
		URL,
		URLSearchParams,
		DOMException,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		AbortController,
		window: {fetch: (...args) => world.fetch(...args), addEventListener() {}},
		location: new URL('https://rapier.website/notes'),
		navigator: {onLine: true},
		sessionStorage: pendingStorage(),
		addEventListener() {},
		removeEventListener() {},
		document: {
			hidden: false,
			addEventListener() {},
			createElement: tag => new Element(tag),
			querySelector: () => null,
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
		},
		setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, {fn, delay}); return id; },
		clearTimeout: id => timers.delete(id),
		openDialog() {},
		closeDialog() {},
		renderSettings() {},
		showToast() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/sync-key-picture'},
		RapierProducts: {WEB_FREE_SYNC: ['cloudflare']},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}, host: {}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierBootFactsPublished: Promise.resolve(),
		_rapierNotes: state,
		_rapierNotesStore: store,
		rapier: {identity, document: {filename: file}},
		_rapierNotesReady: async () => {},
		_rapierNotesRemindSync() {},
		_rapierNotesAskPersistenceOnce() {},
		_rapierNotesFolderChanged: async () => {
			const snap = await row.folder.read();
			state.index = snap.index;
			state.indexBase = structuredClone(snap.index);
		},
		_rapierNotesPending: {known: () => null, retain: () => true, forget() {}, entry: () => null, retireExact: () => true},
		_rapierMutationStamp: () => stamp,
		_rapierMutationStampIsCurrent: s => s === stamp,
		_rapierMutationStampSharesDocument: s => s === stamp,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierNotesHasStore: () => true,
		_rapierNotesHeadSettle() {},
		_rapierNotesHeadIdle: () => null,
		_rapierSourceText: () => sourceText,
		_rapierCaptureSettledExternalDocument: () => ({generation, canonical: sourceText, stamp, ledger: currentLedger}),
		_rapierNotesMarkClean: captured => {
			state.savedGen = captured.generation;
			state.savedReceipt = {proof: state.currentProof, generation: captured.generation, stamp: captured.stamp};
		},
		_rapierNotesHold: (name, text) => state.texts.set(name, text),
		_rapierNotesEditor: async () => false,
		_rapierNotesLoad: async () => {},
	});
	context.window.top = context.window;
	vm.runInContext(notesProgram + '\n' + sheetProgram + '\n;globalThis.__sync = _rapierNotesSyncUi;', context, {
		filename: 'notes-save-and-sync-ui.js',
	});
	const ui = context.__sync;

	async function waitIdle() {
		const deadline = Date.now() + 5000;
		for (let quiet = 0; quiet < 4;) {
			if (Date.now() > deadline) throw new Error('rig did not settle');
			await new Promise(done => setImmediate(done));
			const keyBusy = (await keyOwner?.status())?.busy === true;
			quiet = ui.status().busy || keyBusy ? 0 : quiet + 1;
		}
	}

	async function connect() {
		ui.open({others: true});
		while (ui.status().busy || !body.children.length) await new Promise(done => setImmediate(done));
		body.children.find(el => el.dataset?.syncKey === 'plain-key:' + provider).click();
		while (!body.children.find(el => el.dataset?.syncKey === 'plain-connect')) {
			await new Promise(done => setImmediate(done));
		}
		const inputs = body.querySelectorAll('input').filter(el => el.type === 'text' || el.type === 'password');
		const values = provider === 'webdav'
			? [WEBDAV_FIXTURE.endpoint, WEBDAV_FIXTURE.username, WEBDAV_FIXTURE.password, place]
			: [S3_FIXTURE.endpoint, S3_FIXTURE.bucket, S3_FIXTURE.region, S3_FIXTURE.accessKeyId, S3_FIXTURE.secretAccessKey, place];
		inputs.forEach((el, index) => { el.value = values[index]; });
		body.children.find(el => el.dataset?.syncKey === 'plain-connect').click();
		while (!(await Api.readSyncState(row.folder)).plain?.replica || ui.status().busy) {
			await new Promise(done => setImmediate(done));
		}
		close.click();
		await waitIdle();
	}

	async function createNoteAndAddPicture({flushSave = true} = {}) {
		await row.folder.create(seed, file);
		await row.folder.createAttachment('picture.png', PNG_BYTES, {exact: true});
		const snap = await row.folder.read();
		state.index = snap.index;
		state.indexBase = structuredClone(snap.index);
		const entry = snap.index.notes[file];
		const canon = await row.folder.readCanonical({file, id: entry.id});
		sourceText = canon.text;
		currentLedger = canon.ledger;
		state.current = file;
		state.currentProof = Object.freeze({
			file,
			id: entry.id,
			text: canon.text,
			digest: canon.digest,
			ledger: canon.ledger.sha256,
			folder: store.folder,
			bytes: store.bytes,
			authority: identity.authority,
			epoch: identity.epoch,
		});
		const asset = await createAsset(PNG_BYTES, {width: 2, height: 2});
		const nextText = appendAssetText(
			sourceText + '\n![Picture][' + asset.reference + ']\n![Attachment](attachments/picture.png)\n',
			asset
		).source;
		currentLedger = replaceLedgerText(currentLedger, nextText, {
			actor: {kind: 'human', id: 'local'},
			operation: 'Insert image',
			at: 1700000001000,
		});
		sourceText = nextText;
		generation++;
		if (flushSave) await context._rapierNotesFlush();
		else await context._rapierNotesSave(file, nextText, currentLedger);
		return nextText;
	}

	async function callRunnerSync() {
		let guardCount = 0;
		const raw = await ui.syncNow({guard: () => { guardCount = Math.min(guardCount + 1, 65); }});
		return {
			result: JSON.parse(JSON.stringify(raw)),
			guardCount,
			keyBoundary: guardCount > 0 && guardCount <= 4 ? BOUNDARIES[guardCount - 1] : null,
		};
	}

	function remoteBytes(name) {
		if (provider === 'webdav') return world.stores.webdav.get('/dav/' + place + '/' + name)?.bytes ?? null;
		return world.stores.s3.get(place + '/' + name) ?? null;
	}

	async function inspectCore() {
		const plain = (await Api.readSyncState(row.folder)).plain;
		const journal = plain?.replica ? await readReplicaCheckpoint(plain.replica) : null;
		const coreSettled = Boolean(
			journal &&
			!Object.keys(journal.pending).length &&
			!journal.moves?.length &&
			!Object.keys(journal.holds || {}).length &&
			Object.entries(journal.files).every(([name, hash]) => journal.base[name]?.hash === hash) &&
			Object.keys(journal.base).every(name => Object.hasOwn(journal.files, name))
		);
		return {journal, coreState: journal?.last ?? null, coreSettled};
	}

	return {
		world,
		row,
		ui,
		body,
		close,
		controls,
		file,
		place,
		get keyOwner() { return keyOwner; },
		connect,
		waitIdle,
		createNoteAndAddPicture,
		callRunnerSync,
		remoteBytes,
		inspectCore,
		closeAll: async () => { await waitIdle().catch(() => {}); await row.folder.close(); },
	};
}

for (const provider of ['webdav', 's3']) {
	test(provider + ': first sync after picture save never stays busy at post-flush guard (settle window and 2 ms disk delay)', async t => {
		const f1 = await createKeyPictureRig(provider, {settleTicks: 67});
		t.after(() => f1.closeAll());
		await f1.connect();
		const connectRequests1 = f1.world.requests.length;
		const expectedText1 = await f1.createNoteAndAddPicture({flushSave: true});
		await f1.waitIdle();

		const attempts = [];
		let sync1;
		for (let n = 0; n < 3; n++) {
			await f1.waitIdle();
			sync1 = await f1.callRunnerSync();
			attempts.push(sync1);
			if (sync1.result?.reason !== 'notes_sync_busy') break;
		}
		assert.equal(attempts.length, 1, provider + ' first sync after picture must complete on the first attempt without notes_sync_busy');
		assert.deepEqual(sync1.result, {action: 'now', synced: true, complete: true, held: 0, conflicts: 0});
		assert.equal(sync1.guardCount, 4);
		assert.equal(sync1.keyBoundary, 'post_flush_guard_reached');
		assert.equal(f1.ui.status().busy, false, provider + ' UI must not remain busy when syncNow resolves');
		assert.equal(f1.keyOwner.busy(), false, provider + ' key session must not remain busy when syncNow resolves');
		assert.ok(f1.world.requests.length > connectRequests1, provider + ' syncNow must dispatch provider requests');
		const core1 = await f1.inspectCore();
		assert.equal(core1.coreState, 'synced');
		assert.equal(core1.coreSettled, true);
		assert.equal(Object.keys(core1.journal.outcomes).length, 0);
		assert.deepEqual(f1.remoteBytes(f1.file), Integrity.exactBytes(expectedText1));
		assert.deepEqual(f1.remoteBytes('attachments/picture.png'), PNG_BYTES);

		const f2 = await createKeyPictureRig(provider, {diskDelayMs: 2});
		t.after(() => f2.closeAll());
		await f2.connect();
		const expectedText2 = await f2.createNoteAndAddPicture({flushSave: true});
		await f2.waitIdle();

		const first = await f2.callRunnerSync();
		assert.deepEqual(first.result, {action: 'now', synced: true, complete: true, held: 0, conflicts: 0});
		assert.equal(f2.ui.status().busy, false, provider + ' flush-triggered local handoff must not wake up after syncNow and hold busy');
		assert.equal(f2.keyOwner.busy(), false);

		const second = await f2.callRunnerSync();
		assert.deepEqual(second.result, {action: 'now', synced: true, complete: true, held: 0, conflicts: 0});
		assert.deepEqual(f2.remoteBytes(f2.file), Integrity.exactBytes(expectedText2));
		assert.deepEqual(f2.remoteBytes('attachments/picture.png'), PNG_BYTES);
	});

	test(provider + ': sync during picture handoff waits for queued local handoffs and never reports unconfirmed or failed', async t => {
		const heldHandoff = {armed: false, entered: latch(), release: latch()};
		const f = await createKeyPictureRig(provider, {
			configure: row => {
				const folder = row.folder;
				const owner = Object.create(folder.owner);
				const surface = Object.create(folder);
				Object.defineProperty(owner, 'acquire', {
					value: async (...args) => {
						const lease = await folder.owner.acquire(...args);
						const wrapped = Object.create(lease);
						Object.defineProperty(wrapped, 'release', {
							value: async (...releaseArgs) => {
								const out = await lease.release(...releaseArgs);
								if (heldHandoff.armed) {
									const bytes = row.data.get('.rapier-sync.json');
									const plain = bytes && JSON.parse(new TextDecoder().decode(bytes)).plain;
									const journal = plain?.replica?.text && JSON.parse(plain.replica.text);
									if (journal?.files?.['attachments/picture.png']) {
										heldHandoff.armed = false;
										heldHandoff.entered.resolve();
										await heldHandoff.release.promise;
									}
								}
								return out;
							},
						});
						return wrapped;
					},
				});
				Object.defineProperty(surface, 'owner', {value: owner});
				row.folder = surface;
			},
		});
		t.after(async () => {
			heldHandoff.release.resolve();
			await f.closeAll();
		});
		await f.connect();
		const connectRequests = f.world.requests.length;

		const preRead = {entered: latch(), release: latch()};
		f.controls.read = preRead;
		heldHandoff.armed = true;
		const expectedText = await f.createNoteAndAddPicture({flushSave: false});
		await preRead.entered.promise;

		assert.equal(f.ui.status().busy, false);
		assert.equal((await f.keyOwner.status()).busy, false);

		f.controls.settle = async () => {
			f.controls.settle = null;
			preRead.release.resolve();
			await heldHandoff.entered.promise;
			for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done));
		};

		const duringPromise = f.callRunnerSync();
		for (let i = 0; i < 8; i++) await new Promise(done => setImmediate(done));
		heldHandoff.release.resolve();

		const during = await duringPromise;
		assert.notEqual(during.result?.reason, 'notes_sync_unconfirmed');
		assert.notEqual(during.result?.reason, 'notes_sync_failed');
		assert.deepEqual(during.result, {action: 'now', synced: true, complete: true, held: 0, conflicts: 0});
		assert.equal(during.guardCount, 4);
		assert.equal(during.keyBoundary, 'post_flush_guard_reached');
		assert.ok(f.world.requests.length > connectRequests);
		assert.equal(f.ui.status().busy, false);
		assert.equal(f.keyOwner.busy(), false);

		await f.waitIdle();
		const after = await f.callRunnerSync();
		assert.deepEqual(after.result, {action: 'now', synced: true, complete: true, held: 0, conflicts: 0});
		assert.deepEqual(f.remoteBytes(f.file), Integrity.exactBytes(expectedText));
		assert.deepEqual(f.remoteBytes('attachments/picture.png'), PNG_BYTES);
	});
}
