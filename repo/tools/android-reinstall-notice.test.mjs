// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.search(new RegExp('(async )?function ' + name + '\\('));
	assert.notEqual(start, -1, name + ' is missing');
	let depth = 0, seen = false;
	for (let i = source.indexOf('{', start); i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') { depth++; seen = true; }
		else if (ch === '}') { depth--; if (seen && depth === 0) return source.slice(start, i + 1); }
	}
	throw new Error(name + ' did not close');
}

const engine = read('editor/engine.js');
const WORDS = 'If you are having issues with the Android app, please try uninstalling and reinstalling.';

function opens(flag, count = 2) {
	const store = new Map(), shown = [];
	const notice = new Function('globalThis', 'localStorage', 'showToast',
		extractFunction(engine, '_rapierAndroidReinstallNotice') + '\nreturn _rapierAndroidReinstallNotice;')(
		flag === undefined ? {} : {__RAPIER_ANDROID_UPDATED: flag},
		{getItem: key => store.has(key) ? store.get(key) : null, setItem: (key, value) => store.set(key, String(value))},
		(msg, type, action) => shown.push({msg, type, action}));
	const seen = [];
	for (let i = 0; i < count; i++) { const before = shown.length; notice(); seen.push(shown.slice(before)); }
	return seen;
}

test('an updated Android install sees the notice once, and it stays until closed', () => {
	const [first, second] = opens(true);
	assert.equal(first.length, 1);
	assert.equal(first[0].msg, WORDS);
	assert.notEqual(first[0].type, 'error');
	assert.equal(first[0].action?.stay, true);
	assert.equal(first[0].action?.kind, 'android-reinstall');
	assert.equal(second.length, 0);
});

test('a fresh Android install never sees it, even after a later update', () => {
	const store = new Map(), shown = [];
	const make = flag => new Function('globalThis', 'localStorage', 'showToast',
		extractFunction(engine, '_rapierAndroidReinstallNotice') + '\nreturn _rapierAndroidReinstallNotice;')(
		{__RAPIER_ANDROID_UPDATED: flag},
		{getItem: key => store.has(key) ? store.get(key) : null, setItem: (key, value) => store.set(key, String(value))},
		msg => shown.push(msg));
	make(false)();
	make(true)();
	assert.deepEqual(shown, []);
});

test('the website and other hosts never see it', () => {
	assert.deepEqual(opens(undefined), [[], []]);
});

test('the notice runs as the editor opens in the opaque middle box, and every Android flavor sets the flag before the page runs', () => {
	assert.match(engine, /:scope > \.toast\[data-notice-kind="android-reinstall"\]:not\(\[hidden\]\)/);
	assert.match(engine, /_rapierBootNotice\(context\);\n\t_rapierAndroidReinstallNotice\(\);/);
	const shell = read('android/app/src/main/java/app/rapier/MainActivity.kt');
	assert.match(shell, /lastUpdateTime > it\.firstInstallTime/);
	assert.match(shell, /globalThis\.__RAPIER_ANDROID_UPDATED = " \+ updated/);
});
