import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {JSDOM} from './node_modules/jsdom/lib/api.js';
import acorn from '../agent/vendor/acorn.mjs';
import {declarations} from './check-satellite-support.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

function extractFunction(source, name) {
	let start = source.indexOf('function ' + name + '(');
	assert.notEqual(start, -1, name + ' is missing');
	if (source.slice(start - 6, start) === 'async ') start -= 6;
	let depth = 0, seen = false;
	for (let i = source.indexOf('{', start); i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') { depth++; seen = true; }
		else if (ch === '}') {
			depth--;
			if (seen && depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error(name + ' did not close');
}

const engine = read('editor/engine.js');
const notes = read('notes/notes.js');
const platform = read('shell/platform.js');
const documents = read('android/app/src/main/java/app/rapier/RapierDocuments.kt');

function install(context) {
	const source = [
		extractFunction(engine, '_rapierMarkExternalIntakeAccepted'),
		extractFunction(engine, '_rapierPresentExternalFileInNotes'),
		extractFunction(notes, '_rapierOpenHeldExternalFile'),
		extractFunction(platform, '_rapierExternalIntakeReleaseDeferred'),
	].join('\n');
	vm.runInContext(source, context);
	return context;
}

function host() {
	const box = {
		attempted: [],
		deferred: [],
		released: [],
		opened: [],
		nextOpen: false,
		library: false,
		_rapierNotes: {mode: true, current: 'active-note'},
		_rapierReleaseEmptyPaintOverExternalFile: async () => {},
	};
	const context = vm.createContext(box);
	context.document = {
		body: {classList: {contains: () => context.library === true}},
		documentElement: {classList: {add() {}, remove() {}}},
	};
	context.window = {RapierPlatform: {files: {clearIntake(payload) {
		const id = payload && payload.nativeIntakeId;
		context.attempted.push(id);
		if (context._rapierExternalIntakeReleaseDeferred(payload)) {
			context.deferred.push(id);
			return;
		}
		context.released.push(id);
	}}}};
	context.rapierOpenPlatformPayload = async payload => {
		context.opened.push(payload);
		const admitted = context.nextOpen === true;
		if (admitted) context._rapierMarkExternalIntakeAccepted(payload);
		context.window.RapierPlatform.files.clearIntake(payload);
		return admitted;
	};
	return install(context);
}

test('an active note keeps native intake until the open that admits the file', async () => {
	const context = host();
	const first = {text: 'first exact file', name: 'first.txt', nativeIntakeId: 101};
	const second = {text: 'second exact file', name: 'second.txt', nativeIntakeId: 102};
	await context._rapierPresentExternalFileInNotes(first);
	await context._rapierPresentExternalFileInNotes(second);
	assert.deepEqual([...context._rapierHeldExternalFiles], [first, second]);
	await context._rapierPresentExternalFileInNotes(first);
	assert.deepEqual([...context._rapierHeldExternalFiles], [first, second], 'redelivery does not duplicate a held id');
	assert.deepEqual(context.attempted, [101, 102, 101]);
	assert.deepEqual(context.deferred, [101, 102, 101]);
	assert.deepEqual(context.released, []);
	assert.deepEqual(context.opened, []);
	context.deferred.length = 0;

	let finish;
	context.rapierOpenPlatformPayload = payload => new Promise(resolve => {
		finish = admitted => {
			if (admitted) context._rapierMarkExternalIntakeAccepted(payload);
			context.window.RapierPlatform.files.clearIntake(payload);
			resolve(admitted);
		};
	});
	const pending = context._rapierOpenHeldExternalFile(first);
	const overlapped = context._rapierOpenHeldExternalFile(first);
	assert.equal(await overlapped, false);
	assert.deepEqual([...context._rapierHeldExternalFiles], [first, second]);
	finish(false);
	assert.equal(await pending, false);
	assert.deepEqual([...context._rapierHeldExternalFiles], [first, second]);
	assert.deepEqual(context.deferred, [101]);
	assert.deepEqual(context.released, []);

	context.rapierOpenPlatformPayload = async payload => {
		context._rapierMarkExternalIntakeAccepted(payload);
		context.window.RapierPlatform.files.clearIntake(payload);
		return true;
	};
	assert.equal(await context._rapierOpenHeldExternalFile(second), false, 'the second arrival cannot pass the refused head');
	assert.equal(await context._rapierOpenHeldExternalFile(first), true);
	assert.equal(context._rapierHeldExternalFiles.length, 0);
	assert.deepEqual(context.released, [101, 102]);
});

test('a newer held file is not dropped when an older open admits', async () => {
	const context = host();
	const first = {text: 'first', name: 'first.txt', nativeIntakeId: 101};
	const second = {text: 'second', name: 'second.txt', nativeIntakeId: 102};
	await context._rapierPresentExternalFileInNotes(first);
	assert.deepEqual(context.released, []);
	context.deferred.length = 0;
	let finish;
	context.rapierOpenPlatformPayload = payload => payload === first ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(false);
	const pending = context._rapierOpenHeldExternalFile(first);
	await context._rapierPresentExternalFileInNotes(second);
	assert.deepEqual(context.deferred, [102]);
	assert.deepEqual(context.released, []);
	context.deferred.length = 0;
	finish(true);
	assert.equal(await pending, false, 'the later arrival refuses without discarding its bytes');
	assert.deepEqual([...context._rapierHeldExternalFiles], [second]);
	context.window.RapierPlatform.files.clearIntake(first);
	assert.deepEqual(context.released, [101]);
	assert.deepEqual(context.deferred, []);
});

test('without an active note the file opens and the hold path does not clear intake', async () => {
	const context = host();
	context._rapierNotes = {mode: false, current: null};
	context.library = true;
	context.rapierOpenPlatformPayload = async payload => { context.opened.push(payload); return true; };
	const payload = {text: 'ordinary', name: 'ordinary.txt', nativeIntakeId: 7};
	await context._rapierPresentExternalFileInNotes(payload);
	assert.equal(context.opened[0], payload);
	assert.deepEqual(context.attempted, []);
	assert.equal(context.released.length, 0);
});

test('release stays deferred only for the held intake that has not been admitted', () => {
	const context = host();
	const held = {nativeIntakeId: 101};
	context._rapierHeldExternalFiles = [held];
	assert.equal(context._rapierExternalIntakeReleaseDeferred(held), true);
	assert.equal(context._rapierExternalIntakeReleaseDeferred({nativeIntakeId: 102}), false);
	assert.equal(context._rapierExternalIntakeReleaseDeferred({text: 'no id'}), false);
	context._rapierMarkExternalIntakeAccepted(held);
	assert.equal(context._rapierExternalIntakeReleaseDeferred(held), false);
	context._rapierHeldExternalFiles = [];
	assert.equal(context._rapierExternalIntakeReleaseDeferred({nativeIntakeId: 101}), false);
});

test('abandon guards still release, and the transfer wait is still 180 seconds', () => {
	const clearStart = platform.indexOf('clearDocumentIntake: function (payload)');
	const clearSrc = platform.slice(clearStart, platform.indexOf('getRecentFiles:', clearStart));
	const gaveUp = clearSrc.indexOf("_nativeHostNotify('intake.clear', open ? { intakeId: Number(open.id) || 0 } : {})");
	const deferred = clearSrc.indexOf("if (payload.purpose !== 'clipboard' && _rapierExternalIntakeReleaseDeferred(payload)) return true;");
	const named = clearSrc.indexOf("_nativeHostNotify('intake.clear', { intakeId: intakeId })");
	assert.ok(gaveUp > 0 && deferred > gaveUp && named > deferred);
	assert.match(platform, /native document intake timed out/);
	assert.match(platform, /\}, 180000\);/);
	const payloadClear = documents.slice(documents.indexOf('internal fun clearDocumentIntakePayload'));
	assert.match(payloadClear.slice(0, 500), /releaseAbandonedIntake\(request\)/);
	const opener = engine.slice(engine.indexOf('async function rapierOpenPlatformPayload'), engine.indexOf('async function _rapierOpenSvgBlob'));
	const marked = opener.lastIndexOf('if (externalHandoffAccepted) _rapierMarkExternalIntakeAccepted(payload);');
	const cleared = opener.indexOf('files.clearIntake(payload)', marked);
	assert.ok(marked > 0 && cleared > marked);
	assert.equal(notes.includes('if (held) globalThis._rapierHeldExternalFile = null'), false);
	const harness = carrierHost(), context = harness.context;
	try {
		const held = {nativeIntakeId: 101, purpose: 'external'};
		context._rapierHeldExternalFiles.push(held);
		assert.equal(context.clearDocumentIntake(held), true);
		assert.deepEqual(context.nativeClears, [], 'an unadmitted external file stays native');
		context.clearDocumentIntake({...held, purpose: 'clipboard'});
		assert.deepEqual(context.nativeClears, [{operation: 'intake.clear', intakeId: 101}], 'clipboard clearing does not wait for document admission');
		context.nativeClears.length = 0;
		context._nativeIntakeRuntime.transfer = {id: 102};
		context.clearDocumentIntake();
		assert.deepEqual(context.nativeClears, [{operation: 'intake.clear', intakeId: 102}], 'abandon clears the actual pending intake');
		assert.equal(context._nativeIntakeRuntime.generation, 1);
	} finally { harness.close(); }
});

test('a shared text file records a UTF-8 BOM and keeps CR LF', async () => {
	const codecStart = platform.indexOf('function _rapierTextHasDocumentScalars');
	const codecEnd = platform.indexOf('const _rapierProviders');
	assert.ok(codecStart > 0 && codecEnd > codecStart);
	const box = {opened: [], acks: []};
	const context = vm.createContext(box);
	context.TextDecoder = TextDecoder;
	context.TextEncoder = TextEncoder;
	context.Uint8Array = Uint8Array;
	context.Blob = Blob;
	context.DOMException = DOMException;
	vm.runInContext(platform.slice(codecStart, codecEnd) + '\n' + extractFunction(notes, '_rapierOpenSharedTextInEditor'), context);
	const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0x0d, 0x0a]);
	const host = {
		readShared: async () => new Blob([bytes]),
		shareInbox: async (_op, args) => { context.acks.push(args.id); return {acknowledged: true}; },
	};
	context.rapierOpenPlatformPayload = async payload => { context.opened.push(payload); return false; };
	assert.equal(await context._rapierOpenSharedTextInEditor(host, [{id: 'bom', digest: 'fixture', name: 'bom.txt', mime: 'text/plain'}]), false);
	assert.equal(context.opened.length, 1);
	assert.equal(context.opened[0].text, 'A\r\n');
	assert.equal(context.opened[0].text.charCodeAt(0), 0x41);
	assert.equal(context.opened[0].bom, true);
	assert.equal(context.opened[0].admittedBytes, 3);
	assert.deepEqual(context.acks, []);
	context.rapierOpenPlatformPayload = async payload => { context.opened.push(payload); return true; };
	assert.equal(await context._rapierOpenSharedTextInEditor(host, [{id: 'bom', digest: 'fixture', name: 'bom.txt', mime: 'text/plain'}]), true);
	assert.equal(context.opened[1].bom, true);
	assert.equal(context.opened[1].text, 'A\r\n');
	assert.deepEqual(context.acks, ['bom']);
	context.rapierOpenPlatformPayload = async payload => { context.opened.push(payload); return true; };
	await context._rapierOpenSharedTextInEditor({
		readShared: async () => new Blob([new Uint8Array([0x41, 0x0a])]),
		shareInbox: async (_op, args) => { context.acks.push(args.id); return {acknowledged: true}; },
	}, [{id: 'plain', digest: 'fixture', name: 'plain.txt', mime: 'text/plain'}]);
	assert.equal(context.opened.at(-1).bom, false);
	assert.equal(context.opened.at(-1).text, 'A\n');
});

function moduleBindings(source, names) {
	const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
	const wanted = new Set(names);
	const chunks = [];
	const walk = (node, kind) => {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'VariableDeclaration') {
			for (const row of node.declarations) walk(row, node.kind);
			return;
		}
		const name = node.type === 'FunctionDeclaration' ? node.id?.name
			: node.type === 'VariableDeclarator' ? node.id?.name : null;
		if (name && wanted.has(name)) {
			chunks.push(node.type === 'VariableDeclarator'
				? (kind || 'const') + ' ' + source.slice(node.start, node.end) + ';\n'
				: source.slice(node.start, node.end) + '\n');
			wanted.delete(name);
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach(child => walk(child, kind));
			else if (value && typeof value === 'object' && typeof value.type === 'string') walk(value, kind);
		}
	};
	walk(ast);
	assert.deepEqual([...wanted], [], 'missing render bindings');
	return chunks.join('\n');
}

function productionClear(source) {
	const start = source.indexOf('clearDocumentIntake: function (payload) {');
	const end = source.indexOf('getRecentFiles:', start);
	assert.ok(start > 0 && end > start);
	const method = source.slice(start, end).trim().replace(/,\s*$/, '');
	return 'function clearDocumentIntake' + method.slice(method.indexOf('(payload)'));
}

function readOnlyCarrier(source, filename = 'Hello.md') {
	const sha = createHash('sha256').update(source).digest('hex');
	return '<script type="text/markdown" data-filename="' + filename + '" data-kind="markdown" data-sha256="' + sha + '">\n' + source + '\n</script>';
}

function projectClears(calls) {
	return calls.map(call => ({
		id: call.id,
		deferred: call.deferred,
		notified: call.notified,
		text: call.text.startsWith('<script') ? 'html' : call.text,
	}));
}

function carrierHost() {
	const browser = new JSDOM('<!doctype html><html><body></body></html>', {url: 'https://local.example/'});
	const box = {
		calls: [],
		nativeClears: [],
		loaded: [],
		accepted: [],
		retired: [],
		notices: [],
		refuse: false,
		_rapierNotes: {mode: true, current: 'active-note'},
		_rapierAcceptedExternalIntakeId: 0,
		_rapierHeldExternalFiles: [],
		_nativeIntakeRuntime: {transfer: null, last: null, failure: null, generation: 0},
		_rapierBootstrapRuntime: {pendingIntake: null},
		_rapierSourceRuntime: {preparing: null},
		_nativeHostRuntime: {state: {pendingIntake: false}},
		_nativeIntakeFinish() {},
		rapier: {
			identity: {userLoadEpoch: 0, epoch: 1, authority: 'before'},
			document: {filename: 'active-note.md', bom: false, blocks: [{raw: '# Active note'}], source: {}},
			revision: {generation: 0, settled: 0, savedGeneration: 0},
			bindingTransition: {},
		},
	};
	box._nativeHostNotify = (operation, args) => {
		box.nativeClears.push({operation, intakeId: args && args.intakeId});
	};
	const context = vm.createContext(box);
	context.console = console;
	context.crypto = crypto;
	context.Blob = Blob;
	context.TextEncoder = TextEncoder;
	context.Uint8Array = Uint8Array;
	context.document = browser.window.document;
	context.RapierTextCodec = {
		maxDocumentBytes: 64 * 1024 * 1024,
		normalizeDocument: text => text,
		normalizeDocumentAsync: async text => text,
	};
	context.RapierLedgerCarried = {
		readDocument: text => ({text}),
		readParts: () => ({}),
		readBaseElements: () => null,
	};
	context._rapierEmbed = {active: false};
	context._rapierProgressTask = () => ({yield: async () => {}, set() {}, end() {}, signal: {aborted: false}});
	context._rapierLedgerAdmission = () => ({});
	context._rapierReturnedActs = () => null;
	context._rapierWithSettledExternalDocument = async read => ({settled: true, value: read()});
	context._rapierMutationStamp = () => ({documentAuthority: 'before'});
	context._rapierMutationStampIsCurrent = () => true;
	context._rapierUntouchedEdge = () => false;
	context._rapierUiSurfaces = () => [];
	context._rapierIsDirty = () => false;
	context._rapierAwaitPaste = async () => {};
	context._rapierNormalizeVirtualDocumentKind = () => '';
	context._rapierIsBuiltInWelcomeDocument = () => context.rapier.identity.virtualKind === 'welcome';
	context._rapierDirtyMarkOwner = {acknowledge() {}, restore() {}};
	context._rapierBeginBindingTransitionBusy = () => 1;
	context._rapierEndBindingTransitionBusy = () => {};
	context._rapierYieldToPaint = async () => {};
	context._rapierPersistenceRuntime = {recoveryHeld: false};
	context._rapierPersistenceCaptureBlocked = () => false;
	context._rapierCreatePersistenceSnapshot = () => ({});
	context.rapierFlushDirty = async () => true;
	context._rapierGetCanonicalText = () => context.loaded.at(-1)?.text || '';
	context._rapierRetireSetAsideCopies = async text => { context.retired.push(text); };
	context.rapierSetMode = () => {};
	context._notifyDirtyState = () => {};
	context.dismissTransientSurfaces = () => {};
	context._rapierResumeReadingPoint = () => {};
	context._rapierReleaseReadingPoint = () => {};
	context.srAnnounce = () => {};
	context._markSavedGeneration = async () => true;
	context._rapierWebMcpSync = () => {};
	context.showToast = (...args) => { context.notices.push(args.map(String)); };
	context._rapierDocumentReadError = error => String(error && error.message || error);
	context.rapierLoad = async (text, filename, options) => {
		if (context.refuse) return null;
		context.loaded.push({text, filename, saveAsRequired: options.saveAsRequired === true});
		context.rapier.document.filename = filename;
		context.rapier.document.blocks = [{raw: text}];
		context.rapier.identity.epoch = 3;
		context.rapier.identity.authority = 'opened';
		return {epoch: 3, authority: 'opened', generation: 0, documentRevision: 0};
	};
	const renderReader = moduleBindings(read('kit/render-core.mjs'), [
		'_RAPIER_SHARED_SOURCE_TYPE', '_RAPIER_SHARED_ID', '_RAPIER_SHARED_DEFINITION',
		'_rapierSharedDecode', '_rapierSharedResolve', '_rapierSharedSourceHash', '_rapierReadSharedDocument',
	]).replace('async function _rapierReadSharedDocument', 'async function _rapierReadOnlyPage');
	vm.runInContext([
		'const RAPIER_DOCUMENT_NAME_MAX_CHARS = 512;\n' + extractFunction(platform, '_rapierDocumentNameIsAdmissible'),
		extractFunction(platform, '_rapierExternalIntakeReleaseDeferred'),
		productionClear(platform),
		renderReader,
		extractFunction(read('editor/share.js'), '_rapierReadSharedDocument'),
		declarations(engine, [
			'_extOf', '_classifyDocKind', '_rapierIntakeDocKind', '_rapierPendingSource',
			'_rapierMarkExternalIntakeAccepted', '_rapierPresentExternalFileInNotes', '_rapierWatercolorRefusesFile', 'rapierOpenPlatformPayload',
		]),
		extractFunction(notes, '_rapierOpenHeldExternalFile'),
	].join('\n'), context);
	context._rapierRenderModule = () => ({_rapierReadSharedDocument: context._rapierReadOnlyPage});
	const rawClear = context.clearDocumentIntake;
	context.window = {RapierPlatform: {files: {
		clearIntake(payload) {
			const before = context.nativeClears.length;
			const result = rawClear(payload);
			context.calls.push({
				id: Number(payload && payload.nativeIntakeId) || 0,
				deferred: result === true,
				notified: context.nativeClears.length > before,
				text: String(payload && payload.text || ''),
			});
			return result;
		},
		detach: async () => {},
		acceptOpened: async payload => {
			context.accepted.push(Number(payload && payload.nativeIntakeId) || 0);
			return {bound: true};
		},
	}}};
	return {context, close: () => browser.window.close()};
}

test('a held read-only HTML carrier clears its original native intake; plain text still does', async () => {
	const harness = carrierHost();
	const context = harness.context;
	try {
		const html = readOnlyCarrier('Hello');
		const read = await context._rapierReadSharedDocument(html, 'page.html');
		assert.equal(read.source, 'Hello');
		assert.equal(read.filename, 'Hello.md');
		assert.equal(read.kind, 'markdown');
		assert.notEqual(read.editablePage, true);
		assert.equal(await context._rapierReadSharedDocument('A\n', 'plain.txt'), null);

		const carrier = {text: html, name: 'page.html', nativeIntakeId: 101, purpose: 'external', bom: false};
		await context._rapierPresentExternalFileInNotes(carrier);
		assert.equal(await context._rapierOpenHeldExternalFile(carrier), true, JSON.stringify(context.notices));
		assert.deepEqual(projectClears(context.calls), [
			{id: 101, deferred: true, notified: false, text: 'html'},
			{id: 101, deferred: true, notified: false, text: 'html'},
			{id: 101, deferred: false, notified: true, text: 'Hello'},
		]);
		assert.deepEqual(context.nativeClears, [{operation: 'intake.clear', intakeId: 101}]);
		assert.equal(context._rapierHeldExternalFiles.length, 0);
		assert.equal(context._rapierAcceptedExternalIntakeId, 101);
		assert.deepEqual(context.loaded, [{text: 'Hello', filename: 'Hello.md', saveAsRequired: true}]);
		assert.deepEqual(context.retired, ['Hello']);
		assert.deepEqual(context.accepted, []);

		context.calls.length = 0;
		context.nativeClears.length = 0;
		context.loaded.length = 0;
		context._rapierAcceptedExternalIntakeId = 0;
		context.refuse = true;
		const refused = {text: html, name: 'page.html', nativeIntakeId: 303, purpose: 'external', bom: false};
		await context._rapierPresentExternalFileInNotes(refused);
		assert.equal(await context._rapierOpenHeldExternalFile(refused), false);
		assert.equal(context._rapierHeldExternalFiles[0], refused);
		assert.equal(context._rapierAcceptedExternalIntakeId, 0);
		assert.deepEqual(context.nativeClears, []);
		assert.deepEqual(projectClears(context.calls), [
			{id: 303, deferred: true, notified: false, text: 'html'},
			{id: 303, deferred: true, notified: false, text: 'html'},
			{id: 303, deferred: true, notified: false, text: 'Hello'},
		]);

		context.calls.length = 0;
		context.nativeClears.length = 0;
		context.loaded.length = 0;
		context.refuse = false;
		assert.equal(await context._rapierOpenHeldExternalFile(refused), true, 'retry admits the original retained carrier first');
		context.calls.length = context.nativeClears.length = context.loaded.length = 0;
		const plain = {text: 'A\n', name: 'plain.txt', nativeIntakeId: 202, purpose: 'external', bom: false};
		await context._rapierPresentExternalFileInNotes(plain);
		assert.equal(await context._rapierOpenHeldExternalFile(plain), true, JSON.stringify(context.notices));
		assert.equal(context._rapierHeldExternalFiles.length, 0);
		assert.equal(context._rapierAcceptedExternalIntakeId, 202);
		assert.deepEqual(context.loaded, [{text: 'A\n', filename: 'plain.txt', saveAsRequired: false}]);
		assert.deepEqual(context.accepted, [202]);
		assert.deepEqual(context.nativeClears, [{operation: 'intake.clear', intakeId: 202}]);
		assert.deepEqual(projectClears(context.calls), [
			{id: 202, deferred: true, notified: false, text: 'A\n'},
			{id: 202, deferred: false, notified: true, text: 'A\n'},
		]);

		context.calls.length = 0;
		context.nativeClears.length = 0;
		context.loaded.length = 0;
		context.accepted.length = 0;
		context._rapierHeldExternalFiles = [];
		context._rapierAcceptedExternalIntakeId = 0;
		context._rapierNotes = {mode: false, current: null};
		const loose = {text: html, name: 'page.html', nativeIntakeId: 404, purpose: 'external', bom: false};
		assert.equal(await context.rapierOpenPlatformPayload(loose), true, JSON.stringify(context.notices));
		assert.deepEqual(context.nativeClears, [{operation: 'intake.clear', intakeId: 404}]);
		assert.equal(context._rapierAcceptedExternalIntakeId, 0);
		assert.deepEqual(projectClears(context.calls), [
			{id: 404, deferred: false, notified: true, text: 'html'},
			{id: 0, deferred: false, notified: false, text: 'Hello'},
		]);
	} finally {
		harness.close();
	}
});
