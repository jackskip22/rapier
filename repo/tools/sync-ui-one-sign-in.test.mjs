import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const source = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
function page(kept) {
	const dom = new JSDOM('<body></body>', {url: 'https://rapier.website/', runScripts: 'outside-only'});
	const w = dom.window; w.fetch = () => {}; w.kept = kept; w.sessions = [];
	w.eval(`var RapierPlatform = {environment: {id: 'web'}, pro: {}}, RapierStorage = {scope: ''}, _rapierBootFactsPublished = Promise.resolve(),
		_rapierNotesIsLocked = () => false, _rapierNotes = {current: null}, _rapierNotesReady = async () => {}, _rapierNotesStore = {kind: async () => 'opfs', folder: {}},
		_rapierNotesFlush = async () => 1, _rapierNotesStorageKind = async () => 'opfs', _rapierIsDirty = () => false, _rapierMutationStampIsCurrent = () => true,
		rapier = {document: {filename: ''}}, showToast = () => {}, openDialog = () => {}, closeDialog = () => {},
		_rapierNotesSheetCloseSvg = () => document.createElement('span'), _rapierNotesInfoBtn = () => document.createElement('button');
		globalThis.RapierNotesSyncSession = {PROVIDERS: {github: {label: 'GitHub'}, icloud: {label: 'iCloud'}}, OTHER_PROVIDERS: ['github', 'icloud'], KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {},
			providerUsesSignIn: id => id === 'github' || id === 'icloud', providerGate: () => ({ready: true, soon: false, reason: ''}), syncAvailability: () => ({ready: false, reason: ''}),
			readSyncState: async () => kept ? {plain: kept} : {}, createDeviceStorage: options => options,
			createRememberedDevice: () => ({read: async () => ({enabled: true, data: null, retired: {grant: {provider: 'github'}, credentials: []}, binding: JSON.stringify({provider: 'github'})})}),
			createProviderSession: ({provider}) => { const s = {began: 0, status: () => ({provider, authorized: provider === 'github', busy: false, hasConnection: false, gate: {ready: true}}),
				inspect: async () => {}, pause: async () => {}, lock: async () => {}, cancelSetup: async () => ({}), beginSignIn: async () => { s.began++; return ''; }}; sessions.push(s); return s; }};
		${source};globalThis.__ui = _rapierNotesSyncUi;`);
	return w;
}
test('a second service does not sign in while another is signed in with no connection', async () => {
	const w = page(null);
	await w.__ui.signIn('icloud');
	assert.equal(w.sessions.reduce((sum, s) => sum + s.began, 0), 0);
	assert.match(w.document.querySelector('.notes-sync-body').textContent, /sign out of the current service first/);
});
test('the saved connection is known before any press', async () => {
	const w = page({provider: 'github', place: 'Rapier Notes'});
	await new Promise(done => setTimeout(done, 50));
	assert.equal(w.__ui.status().connected, true);
});
