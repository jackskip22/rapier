// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {CLOUDFLARE_SYNC, OTHER_SYNC, SYNC_UNAVAILABLE, syncAvailability} from '../notes/sync-config.mjs';
import {KEY_PLAIN_PROVIDERS} from '../notes/sync-plain-keys.mjs';
import {providerGate} from '../notes/sync-provider-session.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('1.3.0 Sync providers: Microsoft is live with its registered client ID, GitHub/Apple/folder/WebDAV/S3 are ready, and Cloudflare ships faded', () => {
	const webEnv = {url: 'https://rapier.website/notes', native: false, framed: false};

	assert.equal(OTHER_SYNC.onedrive.clientId, 'b0277fb9-9b88-40af-ae4a-ce1a8891f6d2');
	assert.deepEqual(providerGate('onedrive', webEnv), {ready: true, soon: false, reason: ''});
	assert.deepEqual(providerGate('github', webEnv), {ready: true, soon: false, reason: ''});
	assert.deepEqual(providerGate('icloud', webEnv), {ready: true, soon: false, reason: ''});
	assert.ok(KEY_PLAIN_PROVIDERS.includes('webdav') && KEY_PLAIN_PROVIDERS.includes('s3'));

	assert.equal(CLOUDFLARE_SYNC.clientId, '');
	const cfGate = syncAvailability(webEnv);
	assert.equal(cfGate.ready, false);
	assert.equal(cfGate.reason, SYNC_UNAVAILABLE);
	assert.equal(SYNC_UNAVAILABLE, 'sign in with cloudflare will be available soon.');

	const doorSrc = read('notes/door.js');
	class El {
		constructor() { this.hidden = true; this.disabled = false; this.style = {}; this.dataset = {}; this.attributes = {}; this.classList = {toggle() {}}; }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		removeAttribute(k) { delete this.attributes[k]; }
		replaceChildren() {}
	}
	const els = {
		'settings-notes-section': new El(), 'notes-sync-beta': new El(),
		'notes-sync-btn': new El(), 'notes-sync-apple-btn': new El(),
		'notes-sync-microsoft-btn': new El(), 'notes-sync-other-btn': new El(),
	};
	const ctx = vm.createContext({
		location: {hash: '', pathname: '/notes', search: ''},
		history: {state: null, replaceState() {}},
		navigator: {},
		document: {
			documentElement: {classList: {toggle() {}}},
			getElementById: id => els[id] || null,
			createElement: () => new El(),
			addEventListener() {},
		},
		addEventListener() {},
		_rapierPartAvailable: () => true,
		_rapierNotesPart: null,
		RapierParts: {need: async () => {}},
		RapierPlatform: {environment: {id: 'web', android: false, native: false, network: true}},
	});
	ctx.globalThis = ctx;
	vm.runInContext(doorSrc.slice(0, doorSrc.indexOf('\nconst _rapierNotesDoor =')), ctx);
	ctx._rapierNotesSyncKeptOnWeb = () => null;
	ctx._rapierNotesShowDoors();

	assert.equal(els['notes-sync-btn'].style.opacity, '.45', 'Cloudflare box wears .45 fade on website');
	assert.equal(els['notes-sync-microsoft-btn'].disabled, false, 'Microsoft box is enabled on website');
	assert.equal(els['notes-sync-apple-btn'].disabled, false, 'Apple box is enabled on website');

	const oauthKt = read('android-sync/src/main/java/app/rapier/sync/NativeOAuthStorage.kt');
	const screenKt = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.ok(oauthKt.includes('BuildConfig.ONEDRIVE_CLIENT_ID'), 'Android NativeOAuthStorage wires OneDrive client ID');
	assert.ok(screenKt.includes('"Available soon"'), 'Android PlainSetupScreen fades unregistered Cloudflare as Available soon');
});
