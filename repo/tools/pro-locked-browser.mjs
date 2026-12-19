import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {openBrowser, openApp} from './android-sim/launch.mjs';
import {DEVICES} from './android-sim/devices.mjs';
import {PAGE_URL} from './android-sim/host.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';

const root = resolve(process.argv[2] || '.'), out = resolve(process.argv[3] || '/tmp/pro-locked-browser');
await mkdir(out, {recursive: true});
const memory = new Map(), folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'browser-proof'});
const original = '\ufeff# Private journal\r\n\r\nExact words α 😀\r\n';
const note = await folder.create(original, 'Private.md');
const canonical = await folder.readCanonical({file: note.file, id: note.id});
const seed = host => { for (const [name, bytes] of memory) host.files.set(name, {bytes: Buffer.from(bytes), modified: 1760000000000}); };
const browser = await openBrowser(), results = [];
let current;
const undoFailures = [];
function exactUndo(actual, label) {
 try { assert.deepEqual(actual, Buffer.from(original), label); return true; }
 catch (error) { undoFailures.push({cell: label, error: String(error)}); return false; }
}
try {
	for (const dark of [false, true]) {
		let expectedSource = original;
		let packet = null, upload = [], committed = false, interruptedRemoval = false, cancelled = false;
		const app = await openApp(browser, root, DEVICES[0], {dark, platformState: {pro: {available: true, unlocked: true}},
			extraControl(operation, args) {
				if (!dark && packet && !interruptedRemoval && operation === 'notes.store.read.begin' && args.name === 'Private.md') {
					interruptedRemoval = true; throw new Error('Source removal admission refused after cleanup');
				}
				if (operation === 'notes.store.seal.cancel') { cancelled = true; return {}; }
				if (operation === 'notes.store.seal.pending') return null;
				if (operation === 'notes.store.seal.begin') { upload = []; return {id: 'transfer'}; }
				if (operation === 'notes.store.seal.chunk') { const bytes = Buffer.from(args.base64, 'base64'); upload.push(bytes); return {offset: args.offset + bytes.length}; }
				if (operation === 'notes.store.seal.stage') { packet = JSON.parse(Buffer.concat(upload).toString()); return {sealed: 'transfer'}; }
				if (operation === 'notes.store.seal.commit') { committed = true; return {locked: true}; }
			}});
		current = app; seed(app.host);
		await app.page.goto(PAGE_URL + '#v/notes'); await app.page.reload();
		await app.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').waitFor({timeout: 30000});
		await app.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').click();
		await app.page.waitForFunction(async () => (await navigator.locks.query()).held.some(lock => lock.name.startsWith('rapier-notes-input:')));
		const inputPins = await app.page.evaluate(() => navigator.locks.query().then(row => row.held.filter(lock => lock.name.startsWith('rapier-notes-input:'))));
		assert.equal(inputPins.length, 1, 'an ordinary open editor must hold its input lifetime pin');
		await app.page.evaluate(async ({id, original, ledger}) => {
			const digest = value => { const hash = RapierNotesIntegrity.sha256State(); hash.update(RapierNotesIntegrity.exactBytes(value)); return hash.finish(); };
			const base = {version: 1, store: 'native', owner: crypto.randomUUID(), file: 'Private.md', id};
			const delivered = {text: original};
			localStorage.setItem('rapier-notes-opening:lock-fixture', JSON.stringify({...base, request: 'lock-fixture', text: 'Exact words α 😀', digest: digest('Exact words α 😀'), delivered, deliveredDigest: digest(JSON.stringify(delivered))}));
			localStorage.setItem('rapier-notes-pending:lock-fixture', JSON.stringify({...base, text: original, digest: digest(original), history: {sha256: ledger, start: {text: ''}}}));
			const otherOwner = crypto.randomUUID();
			await new Promise(ready => { void navigator.locks.request('rapier-notes-pending-owner:' + otherOwner, async () => {
				ready(); await new Promise(done => { globalThis.otherOpeningRelease = done; });
			}); });
			localStorage.setItem('rapier-notes-opening:other-fixture', JSON.stringify({...base, owner: otherOwner, request: 'other-fixture', id: 'different:1', file: 'Other.md', text: 'Other unfinished words', digest: digest('Other unfinished words')}));
		}, {id: note.id, original, ledger: canonical.ledger.sha256});
		await app.page.locator('#btn-notes-kebab:visible').click();
		await app.page.locator('[data-notes-act="lock-note"]:visible').click();
		await app.page.locator('[data-notes-act="lock-confirm"]:visible').waitFor();
		await app.page.waitForTimeout(500);
		await app.page.screenshot({path: resolve(out, `first-lock-${dark ? 'dark' : 'light'}.png`)});
		await app.page.locator('[data-notes-act="lock-confirm"]:visible').click();
		await app.page.waitForFunction(() => !document.querySelector('.rapier-notes-sheet--open'), null, {timeout: 30000});
		if (!dark) {
			for (let i = 0; i < 100 && !cancelled; i++) await app.page.waitForTimeout(100);
			assert.equal(interruptedRemoval && cancelled, true);
			assert.equal(committed, false); assert.deepEqual(app.host.files.get('Private.md').bytes, Buffer.from(original));
			const origin = await app.page.evaluate(() => performance.timeOrigin);
			await app.page.locator('#btn-overflow:visible').click();
			await app.page.locator('#settings-notes-btn:visible').click();
			assert.equal(await app.page.evaluate(() => performance.timeOrigin), origin, 'the interrupted-lock replay must keep the same retired producer fence');
			await app.page.locator('.rapier-notes-card[data-notes-file="Private.md"]:visible').click();
			await app.page.locator('#editor-blocks').click(); await app.page.keyboard.press('Control+End');
			await app.page.keyboard.type(' Retry kept.');
			await app.page.waitForFunction(() => Object.entries(localStorage).some(([key, serial]) => key.startsWith('rapier-notes-pending:') && serial.includes('Retry kept.')), null, {timeout: 10000});
			await app.page.locator('#btn-undo:visible').click();
			await app.page.locator('#btn-notes-back:visible').click();
			await app.page.locator('.rapier-notes-card[data-notes-file="Private.md"]:visible').waitFor();
			const undo = exactUndo(app.host.files.get('Private.md').bytes, 'ordinary retry exact Undo');
			expectedSource = undo ? original : original.replace(/\r\n$/, ' Retry kept.\r\n');
			assert.deepEqual(app.host.files.get('Private.md').bytes, Buffer.from(expectedSource), 'failed Undo must still keep exactly the typed words');
			await app.page.locator('.rapier-notes-card[data-notes-file="Private.md"]:visible').click();
			await app.page.locator('#btn-notes-kebab:visible').click(); await app.page.locator('[data-notes-act="lock-note"]:visible').click();
			await app.page.locator('[data-notes-act="lock-confirm"]:visible').click();
		}
		for (let i = 0; i < 100 && !committed; i++) await app.page.waitForTimeout(100);
		assert.equal(committed, true, JSON.stringify(app.log));
		assert.equal(app.host.files.has('Private.md'), false);
		const remaining = await app.page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('rapier-notes-'))));
		assert.equal(Object.hasOwn(remaining, 'rapier-notes-opening:lock-fixture'), false);
		assert.equal(Object.hasOwn(remaining, 'rapier-notes-pending:lock-fixture'), false);
		assert.ok(remaining['rapier-notes-opening:other-fixture'].includes('Other unfinished words'));
		assert.equal(JSON.stringify(remaining).includes('Private journal'), false, 'completed transfer must retire selected plaintext custody');
		const copied = packet.files.find(row => row.name === 'Private.md');
		assert.deepEqual(Buffer.from(copied.base64, 'base64'), Buffer.from(expectedSource));
		assert.equal(createHash('sha256').update(Buffer.from(copied.base64, 'base64')).digest('hex'), copied.sha256);
		assert.deepEqual(app.log.filter(row => row.type === 'pageerror'), []);
		results.push({theme: dark ? 'dark' : 'light', firstLock: true, exactSource: true, ordinaryCopyRemoved: true, acknowledgedBrowserCustodyRetired: true, unrelatedInputKept: true, editorInputPin: true, ...(dark ? {} : {interruptedLockReopenKeepsNewInput: true})});
		await app.context.close();
	}
	let keptDrafts = {}, refuseWrites = false;
	const privateApp = await openApp(browser, root, DEVICES[0], {
		platformState: {pro: {unlocked: false}, capabilities: {lockedNotes: true, notesBackup: false, sync: false, syncTransport: false, reminders: false, shareInbox: false, notesPin: false, notesAttachmentOpen: false}},
		extraControl(operation) {
			if (operation === 'notes.store.draft.list') return {files: keptDrafts, token: 'main-frame'};
			if (refuseWrites && operation === 'notes.store.write.begin') throw new Error('Interrupted private save');
		},
		initScript: () => {
			globalThis.privateDrafts = new Map();
			globalThis.RapierLockedDrafts = {write(token, name, value) { if (token !== 'main-frame') return 'Wrong frame'; privateDrafts.set(name, value); return ''; }, remove(token, name) { if (token !== 'main-frame') return 'Wrong frame'; privateDrafts.delete(name); return ''; }};
			for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, {configurable: true, get() { throw new DOMException('Disabled in the private WebView', 'SecurityError'); }});
			const open = indexedDB.open.bind(indexedDB);
			globalThis.privateBrowserDbCalls = [];
			indexedDB.open = (...args) => { privateBrowserDbCalls.push(args[0]); return open(...args); };
			globalThis.privateRecoveryProof = new Promise((resolve, reject) => {
				const request = open('rapier:recovery', 1);
				request.onupgradeneeded = () => request.result.createObjectStore('proof');
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result, tx = db.transaction('proof', 'readwrite');
					tx.objectStore('proof').put('Ordinary recovery must stay untouched', 'sentinel');
					tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error);
				};
			});
			globalThis.readOrdinaryRecoveryProof = () => new Promise((resolve, reject) => {
				const request = open('rapier:recovery', 1);
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result, stores = [...db.objectStoreNames], tx = db.transaction(stores, 'readonly'), rows = [];
					for (const name of stores) { const read = tx.objectStore(name).getAll(); read.onsuccess = () => rows.push({name, values: read.result}); }
					tx.oncomplete = () => { db.close(); resolve(rows); }; tx.onerror = () => reject(tx.error);
				};
			});
		}
	});
	current = privateApp; seed(privateApp.host);
	await privateApp.page.goto(PAGE_URL + '#v/notes'); await privateApp.page.reload();
	await privateApp.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').waitFor({timeout: 30000});
	await privateApp.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').click();
	const checkBrowserRecovery = async () => {
		const result = await privateApp.page.evaluate(async () => { await privateRecoveryProof; return {calls: privateBrowserDbCalls, records: await readOrdinaryRecoveryProof()}; });
		assert.deepEqual(result.calls.filter(name => /recovery|notes|personal/i.test(name)), [], 'private opening or editing accessed an ordinary browser store');
		assert.deepEqual(result.records, [{name: 'proof', values: ['Ordinary recovery must stay untouched']}]);
		return result;
	};
	await checkBrowserRecovery();
	const refusals = await privateApp.page.evaluate(async () => {
        const agent = RapierAgentBrowser, answers = {};
        for (const [name, run] of Object.entries({snapshot: () => agent.snapshot(), context: () => agent.humanContext(), editorContext: () => agent.editorContext(), ledger: () => agent.remoteLedger(), place: () => agent.livePlace.capture(), comparison: () => agent.comparisonExport(), subscribe: () => agent.subscribe(() => {}), subscribeContext: () => agent.subscribeContext(() => {})})) {
            try { const value = await run(); answers[name] = value?.reason || value; } catch (error) { answers[name] = error.code; }
        }
        answers.status = agent.status().reason;
        answers.read = await agent.invoke('read', {});
        answers.pointer = agent.livePlace.pointer(); answers.recovery = agent.agentRecoveryState();
        return answers;
    });
    for (const name of ['snapshot', 'context', 'editorContext', 'ledger', 'place', 'subscribe', 'subscribeContext', 'status']) assert.equal(refusals[name], 'notes_locked', name);
    assert.equal(refusals.read.reason, 'notes_locked'); assert.equal(refusals.comparison, null);
    assert.deepEqual(refusals.pointer, {selection: null, focus: null}); assert.equal(refusals.recovery, null);
    assert.equal((await privateApp.page.locator('body').innerText()).includes('Disabled in the private WebView'), false, 'private opening works with browser persistence disabled');
    results.push({agentDirectRefusals: refusals});
    await privateApp.page.locator('#btn-notes-kebab:visible').click();
	assert.equal(await privateApp.page.locator('[data-notes-act="share"]:visible').count(), 0);
	assert.equal(await privateApp.page.locator('[data-notes-act="open-document"]:visible').count(), 0);
	assert.equal(await privateApp.page.locator('#btn-notes-remind:visible').count(), 0);
	await privateApp.page.waitForTimeout(500);
	await privateApp.page.screenshot({path: resolve(out, 'private-editor.png')});
	await privateApp.host.back();
	await privateApp.page.locator('#editor-blocks').click();
	await privateApp.page.keyboard.press('Control+End');
	await privateApp.page.keyboard.type(' Kept private.');
	await privateApp.page.waitForFunction(() => [...privateDrafts.values()].some(serial => serial.includes('Kept private.')), null, {timeout: 10000});
	await privateApp.page.locator('#btn-undo:visible').click();
	await privateApp.page.locator('#btn-notes-back:visible').click();
	await privateApp.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').waitFor();
	const privateUndo = exactUndo(privateApp.host.files.get('Private.md').bytes, 'private editor exact Undo');
	assert.deepEqual(privateApp.host.files.get('Private.md').bytes, Buffer.from(privateUndo ? original : original.replace(/\r\n$/, ' Kept private.\r\n')), 'failed Undo must still keep exactly the typed words');
	await privateApp.page.locator('.rapier-notes-card[data-notes-file="Private.md"]').click();
	refuseWrites = true;
	await privateApp.page.locator('#editor-blocks').click();
	await privateApp.page.keyboard.press('Control+End');
	await privateApp.page.keyboard.type(' Restart kept.');
	await privateApp.page.waitForFunction(() => [...privateDrafts.values()].some(serial => serial.includes('Restart kept.')), null, {timeout: 10000});
	keptDrafts = await privateApp.page.evaluate(() => Object.fromEntries(privateDrafts));
	await checkBrowserRecovery();
	const draft = Object.values(keptDrafts).map(serial => JSON.parse(serial)).find(row => row.text?.includes('Restart kept.'));
	assert.ok(draft);
	refuseWrites = false;
	await privateApp.page.reload();
	for (let i = 0; i < 100 && !privateApp.host.files.get('Private.md')?.bytes.equals(Buffer.from(draft.text)); i++) await privateApp.page.waitForTimeout(100);
	assert.deepEqual(privateApp.host.files.get('Private.md').bytes, Buffer.from(draft.text), 'reopening replays the encrypted restart draft through the Notes save owner');
	assert.deepEqual(privateApp.log.filter(row => row.type === 'pageerror'), []);
	results.push({privateDomStorageDisabled: true, indexedDbAvailableAndOrdinaryRecoveryUntouched: await checkBrowserRecovery(), privateNoteOpensWithoutPro: true, shareAndDocumentCopyAbsent: true, editKept: true, exactUndo: privateUndo, interruptedSaveReplay: true});
	await privateApp.context.close();
} catch (error) {
	if (current) {
		await current.page.screenshot({path: resolve(out, 'failure.png')}).catch(() => {});
		await writeFile(resolve(out, 'failure.json'), JSON.stringify({error: String(error), log: current.log, calls: current.host.calls.slice(-40), body: await current.page.locator('body').innerText()}, null, 2));
	}
	throw error;
} finally { await browser.close(); }
await writeFile(resolve(out, 'results.json'), JSON.stringify({results, undoFailures}, null, 2) + '\n');
console.log(JSON.stringify({results, undoFailures}));
assert.equal(undoFailures.length, 0, 'Exact Undo failed; all independent locked-note cells above still ran. Compare the pinned root before assigning ownership.');
