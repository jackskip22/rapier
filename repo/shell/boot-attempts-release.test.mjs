import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierAdultGate from '../family/adult-gate.mjs';
import * as RapierProState from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {declarations} from '../tools/check-satellite-support.mjs';
import {ownCommentHits} from '../tools/own-comments.mjs';
import * as RapierNativeOps from './native-ops.mjs';
import * as RapierNativeTransport from './native-transport.mjs';
import * as RapierPreferenceDefinitions from './preferences.mjs';

const platformSrc = readFileSync(new URL('./platform.js', import.meta.url), 'utf8');
const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const selfSrc = readFileSync(new URL('./boot-attempts-release.test.mjs', import.meta.url), 'utf8');
const RapierProducts = pageProducts();
const plain = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));

function makeStorage(backing = new Map(), hooks = {}) {
	return {
		getItem(key) {
			if (hooks.getItem) return hooks.getItem(backing, key);
			return backing.has(key) ? backing.get(key) : null;
		},
		setItem(key, value) {
			if (hooks.setItem) return hooks.setItem(backing, key, String(value));
			backing.set(key, String(value));
		},
		removeItem(key) {
			if (hooks.removeItem) return hooks.removeItem(backing, key);
			backing.delete(key);
		},
	};
}

function bootBrowserShell({localMap = new Map(), sessionMap = new Map(), localHooks = {}, sessionHooks = {}} = {}) {
	const localStorage = makeStorage(localMap, localHooks);
	const sessionStorage = makeStorage(sessionMap, sessionHooks);
	const win = {
		RapierPro: RapierProState,
		RapierProducts,
		RapierAdultGate,
		RapierLedger,
		RapierNativeOps,
		RapierPreferenceDefinitions,
		RapierNativeTransport,
		localStorage,
		sessionStorage,
		location: {origin: 'https://rapier.website', protocol: 'https:', hostname: 'rapier.website', pathname: '/', href: 'https://rapier.website/', hash: '', search: ''},
		navigator: {userAgent: 'Mozilla/5.0'},
		matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
		document: {
			documentElement: {classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }}, style: {setProperty() {}, removeProperty() {}}, dataset: {}, setAttribute() {}, removeAttribute() {}},
			head: {appendChild() {}},
			body: {classList: {add() {}, remove() {}, toggle() {}}},
			getElementById() { return null; },
			createElement() { return {id: '', textContent: '', style: {}, setAttribute() {}, remove() {}}; },
			addEventListener() {},
			removeEventListener() {},
			querySelector() { return null; },
			querySelectorAll() { return []; },
		},
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() {},
		CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
		Event: function (type) { this.type = type; },
		DOMException: globalThis.DOMException,
		URL,
		Blob,
		File,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Promise,
		JSON,
		Math,
		Date,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Error,
		TypeError,
		RangeError,
		RegExp,
		Map,
		Set,
		WeakMap,
		WeakSet,
		Symbol,
		structuredClone,
		parseInt,
		parseFloat,
		isFinite,
		isNaN,
		encodeURIComponent,
		decodeURIComponent,
		btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
		atob: (s) => Buffer.from(s, 'base64').toString('binary'),
		TextEncoder,
		TextDecoder,
		crypto: webcrypto,
		performance: globalThis.performance,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		console,
	};
	win.window = win;
	win.self = win;
	win.top = win;
	win.parent = win;
	win.globalThis = win;
	vm.runInNewContext(platformSrc, win);
	return {win, attempts: win.RapierBootAttempts, localMap, sessionMap};
}

test('this test file carries no comments', () => {
	assert.deepEqual(ownCommentHits('repo/shell/boot-attempts-release.test.mjs', selfSrc), []);
});

test('three abandoned starts in a row reach the hold, release keeps the count, and a good start after that clears it', () => {
	const localMap = new Map();
	let shell = bootBrowserShell({localMap});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 1});

	shell = bootBrowserShell({localMap});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 2});

	shell = bootBrowserShell({localMap});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: true, count: 2});
	assert.equal(shell.attempts.state()?.held, true);

	shell.attempts.settle();
	assert.equal(shell.attempts.state()?.held, true);

	shell.attempts.release();
	const released = plain(shell.attempts.state());
	assert.ok(released, 'release() must not wipe the boot-attempt record');
	assert.equal(released.held, false);
	assert.equal(released.count, shell.attempts.holdAfter - 1);

	shell = bootBrowserShell({localMap});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 2});
	shell.attempts.settle();
	assert.equal(shell.attempts.state(), null);

	shell = bootBrowserShell({localMap});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 1});
});

test('an abandoned start right after release reaches the hold on the next start instead of restarting the crash loop', () => {
	const localMap = new Map();
	bootBrowserShell({localMap}).attempts.begin('browser-recovery');
	bootBrowserShell({localMap}).attempts.begin('browser-recovery');

	const heldShell = bootBrowserShell({localMap});
	assert.deepEqual(plain(heldShell.attempts.begin('browser-recovery')), {held: true, count: 2});
	heldShell.attempts.release();

	const crashedAgain = bootBrowserShell({localMap});
	assert.deepEqual(plain(crashedAgain.attempts.begin('browser-recovery')), {held: false, count: 2});

	const nextStart = bootBrowserShell({localMap});
	assert.deepEqual(plain(nextStart.attempts.begin('browser-recovery')), {held: true, count: 2});
	assert.equal(nextStart.attempts.state()?.held, true);
});

test('quota-full localStorage does not leave a stale lower count masking the next start', () => {
	const localMap = new Map();
	const sessionMap = new Map();
	let full = false;
	const localHooks = {
		setItem(map, key, value) {
			if (full) throw new DOMException('quota full', 'QuotaExceededError');
			map.set(key, value);
		},
	};
	const shell = bootBrowserShell({localMap, sessionMap, localHooks});
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 1});
	full = true;
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: false, count: 2});
	assert.equal(localMap.size, 0);
	assert.deepEqual(plain(shell.attempts.begin('browser-recovery')), {held: true, count: 2});
});

test('background missed-step recovery retry never releases a held boot-attempt guard', async () => {
	const localMap = new Map();
	const {attempts} = bootBrowserShell({localMap});
	attempts.begin('browser-recovery');
	attempts.begin('browser-recovery');
	assert.deepEqual(plain(attempts.begin('browser-recovery')), {held: true, count: 2});

	const runtime = {recoveryHeld: true, historyUnavailable: false, recoveryRetry: null};
	const ctx = vm.createContext({
		window: {RapierBootAttempts: attempts},
		document: {querySelectorAll: () => []},
		console: {warn() {}},
		setTimeout,
		Promise,
		Set,
		_rapierPersistenceRuntime: runtime,
		_rapierReadBootRecovery: async () => ({readable: true, selection: {candidate: null}}),
		_rapierHeldRecoveries: () => [],
		_rapierReadDbState: async () => ({}),
		openRapierDB: async () => ({}),
		_rapierScheduleToastLift: () => {},
		_rapierBootSteps: () => ({recovery: null, restore: null}),
		_rapierOfferUnreadRecovery: () => {},
		showToast: () => {},
		rapierHolds: () => false,
	});
	vm.runInContext(declarations(engineSrc, ['_rapierBeginBootRecovery', '_rapierRetryUnreadRecoveryQuietly', '_rapierBootNotice']), ctx);

	const bootCtx = {missed: new Set(['recovery']), recoveryAttempt: {held: true, count: 2}};
	ctx._rapierBootNotice(bootCtx);
	if (bootCtx.recoveryRetry) await bootCtx.recoveryRetry;
	assert.equal(attempts.state()?.held, true);
	assert.equal(runtime.recoveryHeld, true);

	assert.equal(await ctx._rapierRetryUnreadRecoveryQuietly(), false);
	assert.equal(attempts.state()?.held, true);
	assert.equal(runtime.recoveryHeld, true);
});
