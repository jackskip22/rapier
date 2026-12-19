import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {createByteStore} from './opfs.mjs';
import {createFolder} from './folder.mjs';
import {restoreAndroidBackups} from './android-backup.mjs';
import {exactBytes, sha256} from './integrity.mjs';
import {serializeIndex} from './model.mjs';
import * as H from './history.mjs';
import {withBackupManifest} from './restore.mjs';
import {zipStored} from './zip.mjs';
import {fixture as folderFixture} from '../tools/witnesses/_notes-folder-fixture.mjs';
import {importShell} from '../tools/witnesses/_s7-import-custody.mjs';

const NOTES_DIR = fileURLToPath(new URL('.', import.meta.url));
const ALLOWED_WRITERS = new Set(['owner.mjs', 'folder.mjs']);
const BYTE_STORE_ADAPTERS = new Set(['opfs.mjs', 'opfs-worker.mjs', 'idb-store.mjs', 'native-store.mjs', 'workspace-store.mjs']);

function walkAst(node, visit) {
	if (!node || typeof node !== 'object') return;
	visit(node);
	for (const key of Object.keys(node)) {
		const child = node[key];
		if (Array.isArray(child)) {
			for (const item of child) walkAst(item, visit);
		} else if (child && typeof child.type === 'string') {
			walkAst(child, visit);
		}
	}
}

function isHistoryStringNode(node) {
	if (!node) return false;
	if (node.type === 'Literal' && typeof node.value === 'string') return node.value.startsWith('history/');
	if (node.type === 'TemplateLiteral' && node.quasis.length) return node.quasis[0].value.cooked?.startsWith('history/') === true;
	if (node.type === 'BinaryExpression' && node.operator === '+') return isHistoryStringNode(node.left);
	return false;
}

export function scanModuleForHistoryWrites(filename, source) {
	if (ALLOWED_WRITERS.has(filename) || BYTE_STORE_ADAPTERS.has(filename)) return [];
	let ast;
	try {
		ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', locations: true});
	} catch {
		ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script', locations: true});
	}
	const violations = [];
	walkAst(ast, node => {
		if (filename === 'notes.js' && node.type === 'Property' && !node.computed) {
			const key = node.key.name || node.key.value;
			if (['writeHistory', 'removeHistory', 'historyCommit'].includes(key)) {
				violations.push(`${filename}:${node.loc.start.line}: forbidden store method ${key}`);
			}
		}
		if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && !node.callee.computed) {
			const prop = node.callee.property.name;
			if (['writeHistory', 'removeHistory', 'historyCommit'].includes(prop)) {
				const objSrc = source.slice(node.callee.object.start, node.callee.object.end);
				if (!objSrc.endsWith('folder') && !objSrc.endsWith('owner') && !objSrc.endsWith('lease')) {
					violations.push(`${filename}:${node.loc.start.line}: direct ${prop} outside owner/folder`);
				}
			}
			if ((prop === 'write' || prop === 'writeBlob') && isHistoryStringNode(node.arguments[0])) {
				violations.push(`${filename}:${node.loc.start.line}: direct byte-store ${prop} under history/`);
			}
			if (prop === 'copy' && (isHistoryStringNode(node.arguments[0]) || isHistoryStringNode(node.arguments[1]))) {
				violations.push(`${filename}:${node.loc.start.line}: direct copy under history/`);
			}
		}
	});
	return violations;
}

function guardHistoryStore(rawStore) {
	const historyWrites = [];
	const checkStack = file => {
		if (typeof file !== 'string' || !file.startsWith('history/')) return;
		const frames = String(new Error().stack || '').split('\n').slice(1);
		const notesFrames = [];
		for (const line of frames) {
			const match = /\/notes\/([A-Za-z0-9._-]+\.(?:mjs|js)):(\d+):(\d+)/.exec(line);
			if (!match) continue;
			if (match[1] === 'history-single-writer.test.mjs' && notesFrames.length === 0) continue;
			if (BYTE_STORE_ADAPTERS.has(match[1])) continue;
			notesFrames.push(match[1]);
		}
		const writer = notesFrames[0] || 'external';
		if (!ALLOWED_WRITERS.has(writer)) {
			throw new Error(`Forbidden write to ${file} from ${writer} (outside owner.mjs and folder.mjs)`);
		}
		historyWrites.push({file, writer});
	};
	return {
		historyWrites,
		store: {
			...rawStore,
			async write(file, bytes) {
				checkStack(file);
				return rawStore.write(file, bytes);
			},
			async writeBlob(file, blob, options) {
				checkStack(file);
				return rawStore.writeBlob(file, blob, options);
			}
		}
	};
}

async function readAllHistoryVersions(manifestBytes, noteId, file, readObject) {
	const manifest = H.parseManifest(manifestBytes, {noteId, now: 1800000000000});
	const listed = H.versionsOf(manifest, file);
	const out = [];
	for (const row of listed) {
		const body = await H.materialize(manifest, row.id, readObject);
		out.push({reason: row.reason, time: row.time, title: row.title, hash: row.hash, text: body.text});
	}
	return {canonical: manifest.canonical ? manifest.canonical.sha256 : null, versions: out};
}

test('history/ writes are rejected statically and at runtime outside owner.mjs and folder.mjs', async () => {
	const entries = (await readdir(NOTES_DIR)).filter(name => (name.endsWith('.mjs') || name.endsWith('.js')) && !name.endsWith('.test.mjs')).sort();
	const violations = [];
	for (const name of entries) {
		const src = await readFile(join(NOTES_DIR, name), 'utf8');
		violations.push(...scanModuleForHistoryWrites(name, src));
	}
	assert.deepEqual(violations, []);

	assert.equal(scanModuleForHistoryWrites('rogue.mjs', "await store.write('history/manifests/a!1.json', bytes);").length, 1);
	assert.equal(scanModuleForHistoryWrites('rogue.mjs', "await store.writeHistory('texts/' + h, bytes);").length, 1);
	assert.equal(scanModuleForHistoryWrites('rogue.mjs', "await source.copy(src, 'history/blobs/' + h);").length, 1);
	assert.equal(scanModuleForHistoryWrites('notes.js', "const s = { writeHistory(p, b) { return b; } };").length, 1);

	const memory = new Map();
	const {store, historyWrites} = guardHistoryStore(createByteStore({memory}));
	let now = 1760000000000;
	const folder = createFolder({store, shared: false, namespace: () => 'inv', clock: () => (now += 1000)});
	try {
		await assert.rejects(
			() => store.write('history/texts/' + 'a'.repeat(64), exactBytes('rogue')),
			/outside owner\.mjs and folder\.mjs/
		);

		const created = await folder.create('# Alpha\n\nFirst draft.\n', 'Alpha.md');
		const saved = await folder.save({
			file: created.file,
			id: created.id,
			expectedDigest: created.digest,
			expectedLedger: created.ledger.sha256,
			text: '# Alpha\n\nSecond draft with [Beta](Beta.md).\n'
		});
		await folder.create('# Beta\n\nLinked target.\n', 'Beta.md');
		await folder.controls({file: 'Alpha.md', id: created.id, fields: {pinned: true}});
		await folder.recordHistory({file: 'Alpha.md', id: created.id, expectedDigest: saved.digest});
		await folder.moveFiles([['Beta.md', 'Archive/Beta.md']]);
		await folder.writeHistory('blobs/' + 'b'.repeat(64), exactBytes('owned-blob'), {immutable: true});
		const inv = await folder.historyInventory();
		await folder.tidyHistory(inv.list, {now: now + 90 * 86400000, dayOf: ms => new Date(ms).toISOString().slice(0, 10)});

		const androidMem = new Map();
		const androidSrc = createFolder({store: createByteStore({memory: androidMem}), shared: false, namespace: () => 'andsrc', clock: () => 1750000000000});
		try {
			const one = await androidSrc.create('# Android Note\n\n[d]: data:text/plain;base64,SGVsbG8=\n', 'Android.md');
			await androidSrc.save({file: one.file, id: one.id, expectedDigest: one.digest, expectedLedger: one.ledger.sha256, text: '# Android Note\n\nUpdated.\n'});
		} finally {
			androidSrc.close();
		}
		const files = [];
		for (const [name, bytes] of androidMem) if (!name.startsWith('.')) files.push({name, size: bytes.length, digest: await sha256(bytes)});
		files.sort((a, b) => a.name.localeCompare(b.name));
		const settings = exactBytes('{"values":{},"reviewAccess":false}\n');
		const manifest = {version: 1, createdAt: 1750000005000, files, omitted: [], settingsSize: settings.length, settingsDigest: await sha256(settings), waterPalettesSize: 0, waterPalettesDigest: '0'.repeat(64)};
		const manifestBytes = exactBytes(JSON.stringify(manifest) + '\n'), manifestDigest = await sha256(manifestBytes);
		const meta = new Map([['android-backup/manifest.json', manifestBytes], ['android-backup/settings.json', settings]]);
		let pending = true;
		const reads = new Map();
		await restoreAndroidBackups(folder, async (op, args) => {
			if (op === 'notes.backup.pending') return {sessions: pending ? [{id: 's1', manifest, manifestSize: manifestBytes.length, manifestDigest}] : []};
			if (op === 'notes.backup.read.begin') {
				const b = androidMem.get(args.name) || meta.get(args.name);
				if (!b) return {missing: true};
				if (b.length) reads.set(args.id, b);
				return {size: b.length};
			}
			if (op === 'notes.backup.read.chunk') {
				const b = reads.get(args.id), slice = b.slice(args.offset, args.offset + args.size);
				if (args.offset + slice.length === b.length) reads.delete(args.id);
				return {offset: args.offset, bytes: slice};
			}
			if (op === 'notes.backup.read.close') { reads.delete(args.id); return {}; }
			if (op === 'notes.backup.copy') {
				if (String(args.target || args.name).startsWith('history/')) throw new Error('Android copy bypassed owner for ' + (args.target || args.name));
				const b = androidMem.get(args.name);
				memory.set(args.target || args.name, b.slice());
				return {copied: true, size: b.length, digest: await sha256(b)};
			}
			if (op === 'notes.backup.complete') { pending = false; return {completed: true}; }
			throw new Error(op);
		});

		assert.ok(historyWrites.length >= 10);
		assert.ok(historyWrites.every(row => row.writer === 'owner.mjs'));
	} finally {
		folder.close();
	}
});

test('backup restore into an existing notes folder and exact restore open canonical and old history files unchanged', async () => {
	const srcMem = new Map();
	let clock = 1740000000000;
	const srcFolder = createFolder({store: createByteStore({memory: srcMem}), shared: false, namespace: () => 'bksrc', clock: () => (clock += 60000)});
	let canonicalId, sharedId;
	const canonicalV1 = '# Travel\n\nFirst itinerary.\n\n[icon]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==\n';
	const canonicalV2 = canonicalV1 + '\nSecond stop added.\n';
	const canonicalV3 = canonicalV2 + '\nThird stop confirmed.\n';
	const sharedBackupV1 = '# Shared\n\nBackup draft one.\n';
	const sharedBackupV2 = '# Shared\n\nBackup draft two.\n';
	const legacyId = 'legacy:1';
	const legacyV1 = '# Legacy Note\n\nWritten before canonical ledgers.\n';
	const legacyV2 = '# Legacy Note\n\nSecond pre-canonical version.\n';
	try {
		const c1 = await srcFolder.create(canonicalV1, 'Travel.md');
		canonicalId = c1.id;
		const c2 = await srcFolder.save({file: 'Travel.md', id: canonicalId, expectedDigest: c1.digest, expectedLedger: c1.ledger.sha256, text: canonicalV2});
		await srcFolder.save({file: 'Travel.md', id: canonicalId, expectedDigest: c2.digest, expectedLedger: c2.ledger.sha256, text: canonicalV3});

		const s1 = await srcFolder.create(sharedBackupV1, 'Shared.md');
		sharedId = s1.id;
		await srcFolder.save({file: 'Shared.md', id: sharedId, expectedDigest: s1.digest, expectedLedger: s1.ledger.sha256, text: sharedBackupV2});
	} finally {
		srcFolder.close();
	}

	const rawIndex = JSON.parse(new TextDecoder().decode(srcMem.get('notes.json')));
	rawIndex.notes['Legacy.md'] = {id: legacyId, order: 'z9', created: 1730000000000, modified: 1730000060000};
	srcMem.set('Legacy.md', exactBytes(legacyV2));
	let legacyManifest = H.emptyManifest(legacyId);
	for (const [text, stamp] of [[legacyV1, 1730000000000], [legacyV2, 1730000060000]]) {
		const rec = await H.recordVersion(legacyManifest, {file: 'Legacy.md', text, entry: rawIndex.notes['Legacy.md'], reason: 'save', now: stamp});
		legacyManifest = rec.manifest;
		for (const w of rec.writes) srcMem.set('history/' + w.name, w.bytes);
	}
	srcMem.set('notes.json', exactBytes(serializeIndex(rawIndex)));

	const expectedTravel = await readAllHistoryVersions(srcMem.get('history/' + H.manifestName(canonicalId)), canonicalId, 'Travel.md', name => srcMem.get('history/' + name));
	const expectedLegacy = await readAllHistoryVersions(srcMem.get('history/' + H.manifestName(legacyId)), legacyId, 'Legacy.md', name => srcMem.get('history/' + name));
	const expectedSharedBackup = await readAllHistoryVersions(srcMem.get('history/' + H.manifestName(sharedId)), sharedId, 'Shared.md', name => srcMem.get('history/' + name));
	assert.equal(expectedTravel.versions.length, 3);
	assert.equal(expectedLegacy.canonical, null);
	assert.equal(expectedLegacy.versions.length, 2);

	const backupBundle = await withBackupManifest([...srcMem].map(([name, bytes]) => ({name, bytes})), {appVersion: '1.31.0', stamp: 1745000000000});
	const backupZipBytes = zipStored(backupBundle.entries);

	const fs = folderFixture({bodies: {}});
	const ui = await importShell(fs);
	try {
		assert.equal(ui.store.writeHistory, undefined);
		assert.equal(ui.store.removeHistory, undefined);
		assert.equal(ui.store.historyCommit, undefined);

		const origWrite = ui.store.folder.store.write.bind(ui.store.folder.store);
		const guard = guardHistoryStore({...ui.store.folder.store, write: origWrite});
		ui.store.folder.store.write = guard.store.write;

		const ex1 = await ui.store.folder.create('# Existing\n\nLocal v1.\n', 'Existing.md');
		await ui.store.folder.save({file: 'Existing.md', id: ex1.id, expectedDigest: ex1.digest, expectedLedger: ex1.ledger.sha256, text: '# Existing\n\nLocal v2.\n'});
		const sh1 = await ui.store.folder.create('# Shared\n\nLocal shared v1.\n', 'Shared.md');
		await ui.store.folder.save({file: 'Shared.md', id: sh1.id, expectedDigest: sh1.digest, expectedLedger: sh1.ledger.sha256, text: '# Shared\n\nLocal shared v2.\n'});

		const expectedExisting = await readAllHistoryVersions(fs.data.get('history/' + H.manifestName(ex1.id)), ex1.id, 'Existing.md', name => fs.data.get('history/' + name));
		const expectedLocalShared = await readAllHistoryVersions(fs.data.get('history/' + H.manifestName(sh1.id)), sh1.id, 'Shared.md', name => fs.data.get('history/' + name));

		await ui.importFiles([new File([backupZipBytes], 'real-backup.zip')], 'rapier');
		await ui.store.settle();

		assert.ok(guard.historyWrites.length > 0);
		assert.ok(guard.historyWrites.every(row => row.writer === 'owner.mjs'));

		const shellHistory = async file => {
			const read = await vm.runInContext(`_rapierNotesHistoryRead(${JSON.stringify(file)})`, ui.context);
			assert.equal(read.kind, 'read', `Expected history for ${file} to open`);
			const chronological = read.versions.slice().reverse();
			const materialized = [];
			for (const row of chronological) {
				const body = await H.materialize(read.manifest, row.id, name => ui.store.readHistory(name));
				materialized.push({reason: row.reason, time: row.time, title: row.title, hash: row.hash, text: body.text});
			}
			return {canonical: read.manifest.canonical ? read.manifest.canonical.sha256 : null, versions: materialized};
		};

		assert.deepEqual(await shellHistory('Existing.md'), expectedExisting);
		assert.deepEqual(await shellHistory('Shared.md'), expectedLocalShared);
		assert.deepEqual(await shellHistory('Travel.md'), expectedTravel);
		assert.equal((await ui.store.folder.readCanonical({file: 'Travel.md'})).text, canonicalV3);
		assert.deepEqual(await shellHistory('Legacy.md'), expectedLegacy);

		const renamedShared = await shellHistory('Shared 2.md');
		assert.ok(renamedShared.versions.length >= 2);
		assert.equal(renamedShared.versions[0].text, expectedSharedBackup.versions[0].text);
		assert.equal(renamedShared.versions[1].text, expectedSharedBackup.versions[1].text);
	} finally {
		await ui.close();
	}

	const exactMem = new Map();
	const exactFolder = createFolder({store: createByteStore({memory: exactMem}), shared: false, namespace: () => 'exact'});
	try {
		await exactFolder.restoreSnapshot(backupBundle.entries);
		assert.deepEqual(
			await readAllHistoryVersions(exactMem.get('history/' + H.manifestName(canonicalId)), canonicalId, 'Travel.md', name => exactMem.get('history/' + name)),
			expectedTravel
		);
		assert.deepEqual(
			await readAllHistoryVersions(exactMem.get('history/' + H.manifestName(legacyId)), legacyId, 'Legacy.md', name => exactMem.get('history/' + name)),
			expectedLegacy
		);
	} finally {
		exactFolder.close();
	}
});
