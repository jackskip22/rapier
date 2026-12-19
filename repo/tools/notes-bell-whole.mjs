import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {openBrowser, openApp} from './android-sim/launch.mjs';
import {DEVICES} from './android-sim/devices.mjs';
import {PAGE_URL} from './android-sim/host.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';

const root = resolve(process.argv[2] || '.'), out = resolve(process.argv[3] || '/tmp/notes-bell-whole');
await mkdir(out, {recursive: true});
const memory = new Map(), folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'bell'});
await folder.create('# Note\n\nWords\n', 'Note.md');
const device = DEVICES.find(row => row.id === 'small-phone');
assert.equal(device.width, 360);
const browser = await openBrowser();
try {
	for (const dark of [false, true]) {
		const app = await openApp(browser, root, device, {dark});
		for (const [name, bytes] of memory) app.host.files.set(name, {bytes: Buffer.from(bytes), modified: 1760000000000});
		await app.page.goto(PAGE_URL + '#v/notes'); await app.page.reload();
		const card = app.page.locator('.rapier-notes-card[data-notes-file="Note.md"]');
		await card.waitFor({timeout: 30000}); await card.click();
		await app.page.locator('#btn-notes-remind:visible').waitFor({timeout: 30000});
		await app.page.waitForTimeout(500);
		const facts = await app.page.evaluate(() => {
			const button = document.getElementById('btn-notes-remind'), svg = button.querySelector('svg');
			const box = el => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom}; };
			const clips = [];
			for (let el = button.parentElement; el && el !== document.documentElement; el = el.parentElement) {
				const style = getComputedStyle(el);
				if (style.overflowX !== 'visible' || style.overflowY !== 'visible') clips.push({name: el.tagName + '.' + el.className, ...box(el)});
			}
			return {width: innerWidth, button: box(button), svg: box(svg), clips};
		});
		const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.top >= outer.top - 0.5 && inner.right <= outer.right + 0.5 && inner.bottom <= outer.bottom + 0.5;
		assert.equal(facts.width, 360);
		assert(inside(facts.svg, facts.button), 'the bell icon lies inside its button: ' + JSON.stringify(facts));
		for (const clip of facts.clips) assert(inside(facts.svg, clip), 'the bell icon is not cut by ' + clip.name + ': ' + JSON.stringify(facts));
		await app.page.screenshot({path: resolve(out, `bell-${dark ? 'dark' : 'light'}.png`), clip: {x: 0, y: 0, width: 360, height: 120}});
		await app.context?.close?.();
	}
	console.log('ok');
} finally { await browser.close(); }
