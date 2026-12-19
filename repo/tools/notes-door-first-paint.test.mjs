import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const source = readFileSync(new URL('../notes/door.js', import.meta.url), 'utf8');
test('a part that ran before the first paint keeps the Sync rows', async () => {
	const dom = new JSDOM('<body><p id="notes-sync-beta"></p><button id="notes-sync-apple-btn" hidden></button><button id="notes-sync-microsoft-btn" hidden></button><button id="notes-sync-btn" hidden></button><button id="notes-sync-other-btn" hidden></button><button id="notes-beside-btn"></button></body>',
		{url: 'https://rapier.website/notes', runScripts: 'outside-only'});
	dom.window.eval(`var worn = 0, _rapierNotesPart = {}, _rapierPartAvailable = () => true, _rapierPartWait = () => Promise.resolve(), _rapierPartRetry = () => {},
		_rapierBareLaunch = () => false, RapierPreferences = {read: () => ''}, RapierParts = {need: () => Promise.resolve()},
		RapierPlatform = {environment: {id: 'web', network: true}}, rapier = {identity: {authority: ''}}, _rapierBootFactsPublished = Promise.resolve();
		function _rapierNotesSyncBoxWear() { worn++; for (const id of ['notes-sync-apple-btn', 'notes-sync-microsoft-btn', 'notes-sync-other-btn']) document.getElementById(id).hidden = true; }
		${source}`);
	await new Promise(done => setTimeout(done, 20));
	assert.ok(dom.window.worn >= 1);
	assert.equal(dom.window.document.getElementById('notes-sync-apple-btn').hidden, true);
});
