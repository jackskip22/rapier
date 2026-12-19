import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

test('auto-sized markdown images emit --md-image-auto-width and --md-image-natural-width custom properties matching rapier-app.css', () => {
	const renderSrc = readFileSync(new URL('../kit/render-markdown.mjs', import.meta.url), 'utf8');
	const appCss = readFileSync(new URL('../editor/styles/rapier-app.css', import.meta.url), 'utf8');
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');

	assert.equal(renderSrc.includes('--rapier-image-auto-width'), false);
	assert.equal(renderSrc.includes('--rapier-image-natural-width'), false);
	assert.equal(appCss.includes('--rapier-image-auto-width'), false);
	assert.equal(appCss.includes('--rapier-image-natural-width'), false);
	assert.equal(renderSrc.includes('--md-image-auto-width'), true);
	assert.equal(renderSrc.includes('--md-image-natural-width'), true);
	assert.equal(appCss.includes('width:min(var(--md-image-auto-width),var(--md-image-natural-width))'), true);

	const ctx = vm.createContext({Number, Math});
	vm.runInContext(declarations(engineSrc, ['_rapierImageGeometryFacts']), ctx);
	const facts = ctx._rapierImageGeometryFacts({width: 120, height: 80}, true);
	const names = Array.from(facts.styles, row => row[0]);
	assert.deepEqual(names, ['aspect-ratio', '--md-image-auto-width', '--md-image-natural-width']);
});
