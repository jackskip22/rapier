// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const body = (name) => { const at = source.indexOf('function ' + name + '('); assert.ok(at > 0, name + ' exists'); return source.slice(at, source.indexOf('\n}\n', at)); };

test('a Watercolor launch opens the painting it restored, and a fresh canvas only when there is none', () => {
	const door = source.slice(source.indexOf("// Draw's door at birth"), source.indexOf('// Whether the recipe differs from the snapshot'));
	const shown = door.indexOf("environment?.app === 'watercolor' && await _rapierWatercolorShowDocument()");
	const fresh = door.indexOf("if (!restored) try { rapierOpenDraw(");
	assert.ok(shown > 0 && fresh > shown, 'the restored painting is tried first, the fresh canvas only without it');
});

test('a kept drawing is offered over the untouched painting the app opened from its document', () => {
	const offer = body('_rapierDrawOfferRecovery');
	assert.match(offer, /_rapierDrawCanvasBlank\(true\) \|\| state\.watercolorSaved\?\.session === state\.session && !_rapierDrawChangedSinceOpen\(\)/);
	assert.match(body('_rapierWatercolorShowDocument'), /state\.watercolorSaved = \{session: state\.session, snapshot: state\.openSnapshot\}/);
});
