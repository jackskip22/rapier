// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS} from './parts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('keystrips is a carried part with both strips, after its door in the page, and in Share, the carried page and Android', () => {
	const part = PARTS.find(row => row.id === 'keystrips');
	assert.ok(part, 'tools/parts.mjs has keystrips');
	assert.deepEqual(part.scripts, ['editor/math-keys.js', 'editor/code-keys.js']);
	assert.notEqual(part.fetched, true, 'a saved copy carries it');
	const scripts = JSON.parse(read('editor/scripts.json'));
	const door = scripts.indexOf('editor/keystrips-door.js');
	assert.ok(door >= 0 && door < scripts.indexOf('editor/math-keys.js') && door < scripts.indexOf('editor/code-keys.js'));
	assert.match(read('editor/share.js'), /'keystrips'/);
	assert.match(read('skills/rapier-html/wrap.mjs'), /'rapier-part-keystrips'/);
	assert.match(read('android/app/build.gradle.kts'), /"rapier-keystrips-\*\.txt"/);
	for (const file of part.scripts) assert.match(read(file), /\tschedule\(\);\n\}\)\(\);\n$/, file + ' works out the caret it loads under');
});

function door({coarse, ready = false}) {
	const listeners = new Map(), needs = [];
	const document = {
		addEventListener: (type, fn) => listeners.set(type, fn),
		removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
	};
	const RapierParts = {has: id => id === 'keystrips', ready: () => ready, need: id => { needs.push(id); return Promise.resolve(); }};
	vm.runInNewContext(read('editor/keystrips-door.js'), {document, RapierParts, matchMedia: () => ({matches: coarse})});
	return {listeners, needs};
}

test('the door loads the strips on the first focus on a touch screen, once, and never on a mouse or once loaded', () => {
	const touch = door({coarse: true});
	touch.listeners.get('focusin')();
	assert.deepEqual(touch.needs, ['keystrips']);
	assert.equal(touch.listeners.has('focusin'), false, 'one load');
	const mouse = door({coarse: false});
	mouse.listeners.get('focusin')();
	assert.deepEqual(mouse.needs, []);
	assert.equal(door({coarse: true, ready: true}).listeners.size, 0);
});
