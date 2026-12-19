import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const source = readFileSync(new URL('../editor/pop.js', import.meta.url), 'utf8');
const sleep = ms => new Promise(done => setTimeout(done, ms));
function page() {
	const dom = new JSDOM('<body><div id="toast-root"></div></body>', {runScripts: 'outside-only', pretendToBeVisual: true});
	dom.window.eval('var _rapierModalReturnFocus = () => {};' + source + ';globalThis.__t = {open: _rapierProgressOpen, ahead: _rapierProgressAhead};');
	return {open: dom.window.__t.open, ahead: dom.window.__t.ahead, popup: () => dom.window.document.querySelector('.rapier-progress'),
		label: () => dom.window.document.querySelector('.rapier-progress__label')?.textContent};
}
test('a short wait that follows a shown one never paints', async () => {
	const p = page(), a = p.open({label: 'A'}); a.now(); a.end();
	const b = p.open({label: 'B'});
	assert.notEqual(p.label(), 'B');
	await sleep(20); b.end(); assert.notEqual(p.label(), 'B');
	await sleep(400); assert.equal(p.popup(), null);
});
test('a painted wait stays at least 300 ms', async () => {
	const p = page(), a = p.open({label: 'A'}); a.now(); a.end();
	await sleep(200); assert.ok(p.popup());
	await sleep(250); assert.equal(p.popup(), null);
});
test('a long follower takes the same popup over with no gap', async () => {
	const p = page(), a = p.open({label: 'A'}); a.now(); const first = p.popup(); a.end();
	const b = p.open({label: 'B'});
	await sleep(150); assert.equal(p.popup(), first);
	await sleep(250); assert.equal(p.popup(), first); assert.equal(p.label(), 'B'); b.end();
});
test('a large document shows its popup before the work', async () => {
	const p = page(), row = await p.ahead(600000, {label: 'Opening'});
	assert.equal(p.label(), 'Opening'); row.end();
});
