// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {runSmoothScenario, generateLibrarySpec} from './sync-smooth.mjs';

const syncUiPath = new URL('../notes/sync-ui.js', import.meta.url);

function createUiClockHarness() {
	const source = readFileSync(syncUiPath, 'utf8');
	let nowMs = 1_000_000;
	let nextTimerId = 1;
	const timers = new Map();

	let inFlightResolve = null;
	const syncDispatches = [];
	let handoffCount = 0;

	const owner = {
		status: () => ({provider: 'dropbox', authorized: true, hasConnection: true, busy: Boolean(inFlightResolve)}),
		inspect: async () => {},
		handoffLocal: async () => {
			handoffCount++;
			return {queued: true, state: 'waiting'};
		},
		plainSyncNow: () => new Promise(resolve => {
			syncDispatches.push(nowMs);
			inFlightResolve = () => {
				const r = resolve;
				inFlightResolve = null;
				r({state: 'synced', attention: []});
			};
		}),
		pause: async () => {},
		plainForget: async () => {},
	};

	const api = {
		readSyncState: async () => ({plain: {provider: 'dropbox', place: 'Rapier Notes'}}),
		providerUsesSignIn: id => id === 'dropbox',
		providerGate: () => ({ready: true}),
		createProviderSession: () => owner,
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
	};

	const fakeDate = Object.assign(function Date(...args) { return new globalThis.Date(...args); }, {
		now: () => nowMs,
	});
	const win = {fetch: async () => { throw new Error('unexpected fetch'); }};
	win.top = win;

	const context = vm.createContext({
		console,
		Date: fakeDate,
		URL,
		URLSearchParams,
		DOMException,
		window: win,
		location: new URL('https://rapier.website/notes'),
		navigator: {onLine: true},
		document: {hidden: false, addEventListener() {}},
		addEventListener() {},
		sessionStorage: {getItem: () => null},
		RapierStorage: {scope: '/smooth3'},
		RapierPlatform: {environment: {id: 'web'}, host: {}},
		RapierNotesSyncSession: api,
		_rapierNotesStore: {folder: {}, kind: async () => 'persistent'},
		_rapierNotesReady: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesFolderChanged: async () => {},
		setTimeout(fn, delay) {
			const id = nextTimerId++;
			timers.set(id, {id, dueAt: nowMs + Math.max(0, Number(delay) || 0), fn});
			return id;
		},
		clearTimeout(id) {
			timers.delete(id);
		},
	});

	vm.runInContext(source + '\n;globalThis.sync = _rapierNotesSyncUi;', context, {filename: 'sync-ui.js'});

	const flushMicrotasks = async () => {
		for (let i = 0; i < 32; i++) await Promise.resolve();
	};

	return {
		ui: context.sync,
		get now() { return nowMs; },
		advance(ms) { nowMs += ms; },
		timers,
		syncDispatches,
		get handoffCount() { return handoffCount; },
		async finishInFlightSync() {
			assert.ok(inFlightResolve, 'expected an in-flight sync');
			inFlightResolve();
			await flushMicrotasks();
		},
		async fireDueTimers() {
			for (;;) {
				const due = [...timers.values()].filter(t => t.dueAt <= nowMs).sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);
				if (!due.length) break;
				const next = due[0];
				timers.delete(next.id);
				next.fn();
				await flushMicrotasks();
			}
		},
		flushMicrotasks,
	};
}

test('notes/sync-ui.js sends a save that landed during an active sync within the 1,600 ms debounce instead of waiting 60 s', async () => {
	const h1 = createUiClockHarness();
	const firstSync = h1.ui.syncNow();
	await h1.flushMicrotasks();
	assert.equal(h1.syncDispatches.length, 1);

	h1.advance(2000);
	h1.ui.changed('saved');
	await h1.flushMicrotasks();
	assert.equal(h1.handoffCount, 1);

	h1.advance(500);
	await h1.finishInFlightSync();
	await firstSync;

	const armed1 = [...h1.timers.values()];
	assert.equal(armed1.length, 1, 'expected one follow-up timer armed after sync ends');
	const wait1 = armed1[0].dueAt - h1.now;
	assert.ok(wait1 <= 1600, `expected follow-up sync scheduled within 1,600 ms debounce, got ${wait1} ms`);

	h1.advance(1600);
	await h1.fireDueTimers();
	assert.equal(h1.syncDispatches.length, 2, 'follow-up sync must dispatch within 1,600 ms after the previous sync ended');
	await h1.finishInFlightSync();

	const h2 = createUiClockHarness();
	const slowSync = h2.ui.syncNow();
	await h2.flushMicrotasks();
	h2.advance(1000);
	h2.ui.changed('saved');
	await h2.flushMicrotasks();
	h2.advance(3000);
	await h2.finishInFlightSync();
	await slowSync;

	const armed2 = [...h2.timers.values()];
	assert.equal(armed2.length, 1);
	const wait2 = armed2[0].dueAt - h2.now;
	assert.ok(wait2 <= 1600, `expected immediate/debounced follow-up (<= 1,600 ms), got ${wait2} ms`);
	await h2.fireDueTimers();
	assert.equal(h2.syncDispatches.length, 2);
	await h2.finishInFlightSync();
});

test('minute-of-typing on slow 1,500 ms link does not stall 60 s when the final burst saves during an active sync (seed 20261205)', async () => {
	const spec = generateLibrarySpec(100, 20261205);
	const run = await runSmoothScenario({
		provider: 'drive',
		noteCount: 100,
		profileId: '1500ms',
		scenario: 'minute-of-typing',
		seed: 20261205,
		maxCpuMs: 45000,
		spec,
	});

	assert.equal(run.aborted, null, `${run.runId} aborted: ${run.aborted}`);
	assert.equal(run.converged, true, `${run.runId} did not converge`);
	assert.equal(run.stateTrace.finalState, 'synced');
	assert.ok(
		run.timeToOtherDeviceMs < 35000,
		`expected final edit delivered without 60 s idle-poll stall (< 35,000 ms), got ${run.timeToOtherDeviceMs} ms`,
	);
});

test('Android companion sends a save that landed during an in-flight PlainOutbox upload within the 1,600 ms debounce instead of stalling 60 s', async () => {
	const source = readFileSync(syncUiPath, 'utf8');
	let nowMs = 2_000_000;
	let nextTimerId = 1;
	const timers = new Map();
	const syncDispatches = [];
	let batch1Uploaded = false;
	let batch2Queued = false;
	let batch2Uploaded = false;

	const companionOwner = {
		connect: async () => ({state: 'waiting', attention: []}),
		syncNow: async () => {
			syncDispatches.push(nowMs);
			if (!batch1Uploaded) {
				if (syncDispatches.length === 1) return {state: 'waiting', attention: []};
				const err = new Error('Previous batch still uploading in PlainOutboxWorker');
				err.code = 'batch_pending';
				throw err;
			}
			if (!batch2Queued) {
				batch2Queued = true;
				return {state: 'waiting', attention: []};
			}
			if (batch2Uploaded) return {state: 'synced', attention: []};
			return {state: 'waiting', attention: []};
		},
		handoffLocal: async () => {
			if (!batch1Uploaded) {
				const err = new Error('Batch 1 already attempted in PlainOutboxWorker');
				err.code = 'batch_pending';
				throw err;
			}
			return {queued: true, state: 'waiting'};
		},
		pause: async () => {},
		forget: async () => {},
	};

	const api = {
		readSyncState: async () => ({plain: {provider: 'companion', place: '6'.repeat(32)}}),
		providerUsesSignIn: () => false,
		providerGate: () => ({ready: true}),
		createPlainCompanionSession: () => companionOwner,
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
	};

	const fakeDate = Object.assign(function Date(...args) { return new globalThis.Date(...args); }, {
		now: () => nowMs,
	});
	const win = {fetch: async () => { throw new Error('unexpected fetch'); }};
	win.top = win;

	const context = vm.createContext({
		console,
		Date: fakeDate,
		URL,
		URLSearchParams,
		DOMException,
		window: win,
		location: new URL('https://appassets.androidplatform.net/rapier.html'),
		navigator: {onLine: true},
		document: {hidden: false, addEventListener() {}},
		addEventListener() {},
		sessionStorage: {getItem: () => null},
		RapierStorage: {scope: '/smooth-android'},
		RapierPlatform: {
			environment: {id: 'android', android: true, native: true},
			pro: {supported: true, state: () => ({state: 'unlocked', ownership: 'owned'})},
			host: {syncTransport: async () => ({state: 'ready', listing: false, ready: false})},
		},
		RapierNotesSyncSession: api,
		_rapierNotesStore: {folder: {}, kind: async () => 'persistent'},
		_rapierNotesReady: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesFolderChanged: async () => {},
		setTimeout(fn, delay) {
			const id = nextTimerId++;
			timers.set(id, {id, dueAt: nowMs + Math.max(0, Number(delay) || 0), fn});
			return id;
		},
		clearTimeout(id) { timers.delete(id); },
	});

	vm.runInContext(source + '\n;globalThis.sync = _rapierNotesSyncUi;', context, {filename: 'sync-ui.js'});
	const flush = async () => { for (let i = 0; i < 32; i++) await Promise.resolve(); };
	const fireDue = async () => {
		for (;;) {
			const due = [...timers.values()].filter(t => t.dueAt <= nowMs).sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);
			if (!due.length) break;
			timers.delete(due[0].id);
			due[0].fn();
			await flush();
		}
	};

	const first = await context.sync.syncNow();
	await flush();
	assert.equal(first.synced, true);
	assert.equal(first.complete, false);
	assert.equal([...timers.values()][0].dueAt - nowMs, 1600, 'waiting companion batch must poll at 1,600 ms, not 60,000 ms');

	nowMs += 200;
	context.sync.changed('saved');
	await flush();

	nowMs += 1600;
	await fireDue();
	const retryWait = [...timers.values()][0].dueAt - nowMs;
	assert.equal(retryWait, 1600, `batch_pending on Android must retry in 1,600 ms instead of stalling 60,000 ms (got ${retryWait} ms)`);

	nowMs += 200;
	batch1Uploaded = true;
	nowMs += 1400;
	await fireDue();
	assert.equal(batch2Queued, true, 'v2 committed on the next 1,600 ms debounce tick without a 60 s stall');

	batch2Uploaded = true;
	nowMs += 1600;
	await fireDue();
	assert.equal([...timers.values()][0].dueAt - nowMs, 60000, 'restores 60,000 ms idle schedule once companion reaches synced');
});
