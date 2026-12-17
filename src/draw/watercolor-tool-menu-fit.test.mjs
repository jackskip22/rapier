// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');
const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

test('tool menu compacts at 820px and 580px, styles inverted thin scrollbar, and shows internal focus cue', () => {
	assert.match(css, /\.rapier-draw-tool-menu\{[^}]*scrollbar-width:thin;scrollbar-color:/);
	assert.match(css, /@media\(max-height:820px\)\{\.rapier-draw-tool-menu-section:first-child \.rapier-draw-tool-menu-head\{height:36px\}/);
	assert.match(css, /@media\(max-height:580px\)\{\.rapier-draw-tool-menu-section:first-child \.rapier-draw-tool-menu-head\{height:24px\}/);
	assert.match(css, /\.rapier-draw-tool-menu-item:not\(\[aria-checked="true"\]\):focus-visible\{outline:none;background:color-mix\(in srgb,var\(--color-bg\) 18%,transparent\)\}/);
	assert.match(css, /\.rapier-draw-tool-menu-item\[aria-checked="true"\]:focus-visible\{outline:none;text-decoration:underline;/);
	assert.match(drawSrc, /function _rapierDrawSetToolMenu\([\s\S]{0,900}?querySelector\('\[aria-checked="true"\],button:not\(\[disabled\]\)'\)\?\.focus\(\{preventScroll:\s*true\}\)/);
});
