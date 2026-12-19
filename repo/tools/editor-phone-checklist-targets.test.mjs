import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {styleText} from './style-text.mjs';
import {chromePath} from './witness.mjs';

function resolveChromiumBinary() {
	if (process.env.RAPIER_CHROME && existsSync(process.env.RAPIER_CHROME)) return process.env.RAPIER_CHROME;
	if (existsSync('/usr/lib/chromium/chromium')) return '/usr/lib/chromium/chromium';
	return chromePath();
}

async function measureChecklistOnPhone(html, coarsePointer) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-phone-checklist-'));
	const proc = spawn(resolveChromiumBinary(), [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--hide-scrollbars',
		'--disable-field-trial-config',
		'--remote-debugging-pipe',
		'--user-data-dir=' + profile,
		'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']});
	const toBrowser = proc.stdio[3];
	const fromBrowser = proc.stdio[4];
	let buf = '';
	let id = 0;
	const pending = new Map();
	fromBrowser.on('data', chunk => {
		buf += chunk.toString('utf8');
		let nul;
		while ((nul = buf.indexOf('\0')) >= 0) {
			const line = buf.slice(0, nul);
			buf = buf.slice(nul + 1);
			if (!line) continue;
			const msg = JSON.parse(line);
			if (msg.id && pending.has(msg.id)) {
				pending.get(msg.id)(msg);
				pending.delete(msg.id);
			}
		}
	});
	const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
		const cur = ++id;
		pending.set(cur, m => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result));
		toBrowser.write(JSON.stringify({id: cur, method, params, ...(sessionId ? {sessionId} : {})}) + '\0');
	});
	try {
		const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
		const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
		await send('Page.enable', {}, sessionId);
		await send('Runtime.enable', {}, sessionId);
		await send('Emulation.setDeviceMetricsOverride', {width: 360, height: 800, deviceScaleFactor: 2, mobile: true}, sessionId);
		if (coarsePointer) {
			await send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5}, sessionId);
			await send('Emulation.setEmulatedMedia', {
				features: [
					{name: 'hover', value: 'none'},
					{name: 'any-hover', value: 'none'},
					{name: 'pointer', value: 'coarse'},
					{name: 'any-pointer', value: 'coarse'},
				],
			}, sessionId);
		}
		const tree = await send('Page.getFrameTree', {}, sessionId);
		await send('Page.setDocumentContent', {frameId: tree.frameTree.frame.id, html}, sessionId);
		const r = await send('Runtime.evaluate', {
			awaitPromise: true,
			returnByValue: true,
			expression: `(() => {
				const boxes = [...document.querySelectorAll('.md-render .task-list-item input[type="checkbox"]')];
				const items = boxes.map((box, idx) => {
					const rect = box.getBoundingClientRect();
					const before = getComputedStyle(box, '::before');
					const glyphTop = rect.top + parseFloat(before.top || '0');
					const glyphHeight = parseFloat(before.height || '0');
					const glyphCenterY = glyphTop + glyphHeight / 2;

					const li = box.closest('.task-list-item');
					let textLeft = null;
					let firstCharCenterY = null;
					const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
					for (let node; (node = walker.nextNode());) {
						const at = node.data.search(/\\S/);
						if (at < 0) continue;
						const range = document.createRange();
						range.setStart(node, at);
						range.setEnd(node, at + 1);
						const cr = range.getBoundingClientRect();
						textLeft = Math.round(cr.left * 100) / 100;
						firstCharCenterY = cr.top + cr.height / 2;
						break;
					}

					const midX = rect.left + rect.width / 2;
					const topHit = document.elementFromPoint(midX, rect.top + 6) === box;
					const midHit = document.elementFromPoint(midX, rect.top + rect.height / 2) === box;
					const botHit = document.elementFromPoint(midX, rect.bottom - 6) === box;

					return {
						idx,
						label: box.getAttribute('aria-label') || String(idx),
						left: Math.round(rect.left * 100) / 100,
						top: Math.round(rect.top * 100) / 100,
						right: Math.round(rect.right * 100) / 100,
						bottom: Math.round(rect.bottom * 100) / 100,
						width: Math.round(rect.width * 100) / 100,
						height: Math.round(rect.height * 100) / 100,
						glyphCenterDelta: firstCharCenterY == null ? 0 : Math.round(Math.abs(glyphCenterY - firstCharCenterY) * 100) / 100,
						textLeft,
						topHit,
						midHit,
						botHit,
					};
				});
				const overlaps = [];
				for (let i = 0; i < items.length; i++) {
					for (let j = i + 1; j < items.length; j++) {
						const a = items[i], b = items[j];
						const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
						const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
						if (ox > 0.05 && oy > 0.05) {
							overlaps.push({a: a.label, b: b.label, overlapX: Math.round(ox * 100) / 100, overlapY: Math.round(oy * 100) / 100});
						}
					}
				}
				return {viewportWidth: window.innerWidth, items, overlaps};
			})()`,
		}, sessionId);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
		return r.result.value;
	} finally {
		if (proc.exitCode === null) {
			const exited = new Promise(r => proc.once('exit', r));
			try { proc.kill('SIGKILL'); } catch {}
			await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
		}
		try { rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {}
	}
}

test('on a 360 px wide phone view, each checklist row box is at least 44 px to tap and no two rows targets overlap', {timeout: 30_000}, async () => {
	const css = styleText('spec/markdown-style.css');
	const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
*{box-sizing:border-box}
html{font-size:16px}
body{margin:0;padding:16px}
${css}
</style>
</head>
<body>
<main class="md-render">
<ul class="contains-task-list">
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" aria-label="row-1"> Seed the north bed</li>
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" checked aria-label="row-2"> Gravel the south path</li>
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" aria-label="row-3"> Wrap a longer checklist line across multiple lines on a 360 px phone screen so wrapped lines stay aligned</li>
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" aria-label="row-4"> Parent item with nested task
<ul class="contains-task-list">
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" checked aria-label="row-4a"> Nested child one</li>
<li class="task-list-item enabled"><input class="task-list-item-checkbox" type="checkbox" aria-label="row-4b"> Nested child two</li>
</ul>
</li>
</ul>
<ul class="contains-task-list">
<li class="task-list-item enabled"><p><input class="task-list-item-checkbox" type="checkbox" aria-label="loose-1"> Loose item one</p></li>
<li class="task-list-item enabled"><p><input class="task-list-item-checkbox" type="checkbox" checked aria-label="loose-2"> Loose item two</p></li>
</ul>
</main>
</body>
</html>`;

	for (const coarse of [true, false]) {
		const res = await measureChecklistOnPhone(html, coarse);
		assert.equal(res.viewportWidth, 360);
		assert.equal(res.items.length, 8);
		for (const item of res.items) {
			assert.ok(item.width >= 44, `${item.label} width must be >= 44 px, got ${item.width}`);
			assert.ok(item.height >= 44, `${item.label} height must be >= 44 px, got ${item.height}`);
			assert.ok(item.glyphCenterDelta <= 4, `${item.label} drawn box must stay centered on first text line (delta=${item.glyphCenterDelta}px)`);
		}
		assert.deepEqual(res.overlaps, [], `checklist tap targets must not overlap (coarse=${coarse}): ${JSON.stringify(res.overlaps)}`);
		for (const item of res.items) {
			assert.equal(item.topHit, true, `${item.label} upper tap area must hit its own checkbox`);
			assert.equal(item.midHit, true, `${item.label} center tap area must hit its own checkbox`);
			assert.equal(item.botHit, true, `${item.label} lower tap area must hit its own checkbox`);
		}
	}
});
