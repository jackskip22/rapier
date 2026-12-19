import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = readFileSync(new URL('../editor/styles/rapier-source.css', import.meta.url), 'utf8');

test('both Settings panels keep 3.5rem titles at -0.03em', () => {
	assert.match(css, /#settings-panel \.settings-section__title,\s*#rapier-notes-settings-panel \.settings-section__title \{ font-size: 3\.5rem; letter-spacing: -0\.03em; \}/);
	assert.match(css, /#settings-panel \.settings-disclosure-glyph-btn,\s*#rapier-notes-settings-panel \.settings-disclosure-glyph-btn \{ font-size: 3\.5rem; \}/);
});

test('no later rule in the panels sets a title smaller', () => {
	for (const m of css.matchAll(/#(?:settings-panel|rapier-notes-settings-panel)[^{]*settings-section__title[^{]*\{([^}]*)\}/g)) {
		const size = /font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)rem/.exec(m[1]);
		if (size) assert.ok(Number(size[1]) >= 3.5, 'a Settings panel title rule sets ' + size[1] + 'rem');
	}
});
