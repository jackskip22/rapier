// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const platformSrc = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');
const popSrc = readFileSync(new URL('../editor/pop.js', import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.indexOf('function ' + name + '(');
	assert.notEqual(start, -1, 'missing function ' + name);
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}') {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error('unclosed ' + name);
}

test('_nativeApplyAccent sets #ffffff foreground on Windows 11 #0078d4 blue and #000000 on bright yellow/green', () => {
	const fnCode = extractFunction(platformSrc, '_nativeApplyAccent');
	let styleNode = null;
	const ctx = {
		_nativeAppId: 'watercolor',
		document: {
			getElementById(id) { return id === 'rapier-windows-accent' ? styleNode : null; },
			createElement() { return {id: '', textContent: '', remove() { styleNode = null; }}; },
			head: { appendChild(n) { styleNode = n; } },
		},
		parseInt,
		Math,
	};
	vm.runInNewContext(fnCode, ctx);
	const fgFor = (hex) => {
		ctx._nativeApplyAccent(hex);
		const m = styleNode?.textContent.match(/--color-accent-foreground:(#[0-9a-f]{6})!important/i);
		assert.ok(m, 'expected --color-accent-foreground in ' + styleNode?.textContent);
		return m[1].toLowerCase();
	};
	assert.equal(fgFor('#0078d4'), '#ffffff');
	assert.equal(fgFor('#0063b1'), '#ffffff');
	assert.equal(fgFor('#ffb900'), '#000000');
	assert.equal(fgFor('#00cc6a'), '#000000');
});

test('Tool and Canvas menus size to content and fit 1366x768 @ 125% (614px CSS height) without clipping', () => {
	assert.match(css, /\.rapier-draw-tool-menu\{[^}]*height:\s*fit-content;\s*max-height:\s*calc\(100dvh - 52px - var\(--draw-safe-top\) - var\(--draw-safe-bottom\)\)/);
	assert.match(css, /@media\s*\(max-height:\s*(?:780|820)px\)\s*\{[\s\S]*?\.rapier-draw-tool-menu-item\s*\{\s*height:\s*40px\s*\}/);
});

test('Inverted top settings bar keeps legible icon contrast on hover/focus and centers desktop water strength', () => {
	assert.doesNotMatch(css, /\.rapier-draw-settings-collapse:active,\.rapier-draw-settings-collapse:focus-visible\{background:var\(--color-surface-hover\)\}/);
	assert.match(css, /\.rapier-draw-settings\s+\.rapier-draw-btn:hover/);
	assert.match(css, /\.rapier-draw-water-load\s+\.rapier-draw-dip-firmness\{justify-content:center;gap:var\(--space-4\)\}/);
});

test('rapierProgress clears transient toast hide state when centering modal progress', () => {
	const at = popSrc.indexOf("setAttribute('data-rapier-centered'");
	assert.notEqual(at, -1);
	const slice = popSrc.slice(Math.max(0, at - 60), at + 220);
	assert.match(slice, /delete\s+root\.dataset\.rapierTransientState/);
	assert.match(slice, /root\.inert\s*=\s*false/);
});
