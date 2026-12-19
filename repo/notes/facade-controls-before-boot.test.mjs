import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from '../tools/node_modules/jsdom/lib/api.js';

const notesSrc = readFileSync(new URL('./notes.js', import.meta.url), 'utf8');
const doorSrc = readFileSync(new URL('./door.js', import.meta.url), 'utf8');
const tailStart = notesSrc.indexOf('async function _rapierNotesRequestRole()');
const tailEnd = notesSrc.indexOf('async function _rapierNotesMountDirectory');

function bootDom({bootPromiseCode = 'new Promise(() => {})', doorThrows = false, includeDoor = true} = {}) {
	const dom = new JSDOM('<!doctype html><html><body><button id="open-btn" data-action="notes-open">Notes</button><button id="pin-btn" data-action="notes-pin">Pin</button><div id="rapier-notes-surface"></div></body></html>', {
		url: 'https://rapier.website/',
		runScripts: 'outside-only',
	});
	dom.window.eval(`
		var opened = 0, pinned = 0, startCleared = 0;
		var _rapierNotesPart = null;
		var _rapierNotes = {open: false, mode: false, index: {notes: {}}, compose: false, sheetMode: 'actions'};
		var _rapierNotesPending = null, _rapierNotesAdmitInverse = () => {}, _rapierNotesStore = {}, _rapierNotesFields = {},
			_rapierNotesSettleDeparture = () => {}, _rapierNotesDepartureCurrent = () => true, _rapierNotesSyncUi = null,
			_rapierNotesOpen = () => { opened++; return Promise.resolve(true); },
			_rapierNotesHeadAct = kind => { if (kind === 'pin') pinned++; return Promise.resolve(); },
			_rapierNotesOpenNote = () => {}, _rapierNotesLeaveNote = () => {}, _rapierNotesEditor = () => {},
			_rapierNotesDocumentBound = () => false, _rapierNotesCurrentFile = () => null, _rapierNotesFlush = () => {},
			_rapierIsNoteDocument = () => false, _rapierLeaveNoteDocument = () => {}, _rapierNotesHandleBack = () => false,
			_rapierNoteDocSettings = () => {}, _rapierNotesBackOver = () => false, _rapierNotesUnlock = () => {},
			_rapierNotesSettingsOpen = () => {}, _rapierNotesSettingsBorrowing = () => false, _rapierNotesSettingsGiveBack = () => {},
			_rapierNotesBinOpen = () => {}, _rapierNotesSnackPlace = () => {}, _rapierNotesHeadTurn = () => {}, _rapierNotesSheetTap = () => {},
			_rapierNotesStorageAnswer = () => {}, _rapierNotesStorageSentence = () => '', _rapierNotesSyncPress = () => {},
			_rapierNotesHostLocked = () => false,
			_rapierNotesShowDoors = () => { if (${doorThrows}) throw new Error('door failure'); },
			_rapierNotesSyncBoxWear = () => {},
			_rapierNotesStartClass = on => { if (!on) startCleared++; },
			_rapierNotesBackFromNote = () => {},
			_rapierPartAvailable = () => true, _rapierPartWait = () => Promise.resolve(), _rapierPartRetry = () => {}, _rapierBareLaunch = () => false;
		var _rapierBootFactsPublished = ${bootPromiseCode};
		var RapierPreferences = {read: () => '', write() {}};
		var RapierPlatform = {environment: {id: 'web', network: true}, host: {}};
		var RapierParts = {need: () => Promise.resolve(), has: () => true};
		var rapier = {identity: {authority: 'doc-1', epoch: 1}, access: {readOnly: false}};
		${includeDoor ? doorSrc : 'var RAPIER_NOTES_URL_AT_BIRTH = "", RAPIER_NOTES_DOOR_AT_BIRTH = false;'}
		${notesSrc.slice(tailStart, tailEnd)}
	`);
	return dom;
}

test('Notes controls answer clicks immediately when _rapierNotesPart is published before _rapierBootFactsPublished resolves', () => {
	const dom = bootDom({bootPromiseCode: 'new Promise(() => {})'});
	assert.ok(dom.window._rapierNotesPart);
	dom.window.document.getElementById('open-btn').click();
	dom.window.document.getElementById('pin-btn').click();
	assert.equal(dom.window.opened, 1);
	assert.equal(dom.window.pinned, 1);
});

test('Notes install runs once after boot facts resolve or reject and survives door wear errors without duplicate handlers', async () => {
	const dom = bootDom({bootPromiseCode: 'Promise.resolve()', doorThrows: false, includeDoor: true});
	await new Promise(r => setTimeout(r, 20));
	dom.window.document.getElementById('open-btn').click();
	assert.equal(dom.window.opened, 1);
	assert.ok(dom.window.startCleared >= 1);
	const dom2 = bootDom({bootPromiseCode: 'Promise.reject(new Error("boot failed"))', doorThrows: true, includeDoor: false});
	await new Promise(r => setTimeout(r, 20));
	dom2.window.document.getElementById('open-btn').click();
	assert.equal(dom2.window.opened, 1);
	assert.ok(dom2.window.startCleared >= 1);
});
