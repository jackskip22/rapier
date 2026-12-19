import {createServer} from 'node:http';
import {chromePath} from './witness.mjs';
import {existsSync, readFileSync} from 'node:fs';
import {extname, join, resolve} from 'node:path';

const repo = resolve(process.argv[2] || '.');
const chromium = await loadChromium();
const chrome = chromePath();
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
	'.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png'};
const server = createServer((request, response) => {
	const path = join(repo, decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname));
	if (!path.startsWith(repo) || !existsSync(path)) { response.writeHead(404); response.end(); return; }
	response.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store'});
	response.end(readFileSync(path));
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
	executablePath: chrome, headless: true,
	args: ['--no-sandbox', '--disable-dev-shm-usage', '--js-flags=--expose-gc'],
});
const failures = [];
try {
	const page = await browser.newPage({viewport: {width: 1280, height: 800}});
	const errors = [];
	page.on('pageerror', error => errors.push(String(error.message || error)));
	await page.goto(origin + '/rapier.html?new=1', {waitUntil: 'domcontentloaded'});
	await page.waitForFunction(() => document.body.classList.contains('rapier-first-ready') || document.body.classList.contains('rapier-boot-failed') || !!document.getElementById('rapier-plain-editor'), null, {timeout: 45000});
	const state = await page.evaluate(() => ({
		ready: document.body.classList.contains('rapier-first-ready'),
		failed: document.body.classList.contains('rapier-boot-failed'),
		plain: !!document.getElementById('rapier-plain-editor'),
		detail: document.getElementById('rapier-boot-failure-detail')?.textContent || document.getElementById('rapier-plain-editor')?.innerText?.slice(0, 240) || '',
		blocks: document.querySelectorAll('#editor-blocks .block-wrapper').length,
		gc: typeof gc,
	}));
	console.log(JSON.stringify({state, errors: errors.slice(0, 5)}, null, 2));
	if (state.gc !== 'function') failures.push('this Chrome did not expose gc, so the boot was not proved');
	if (state.failed || state.plain || !state.ready || state.blocks < 1) failures.push('the editor did not open: ' + (state.detail || JSON.stringify(state)));
	if (errors.some(message => /already been declared|Identifier /.test(message))) failures.push(errors.find(message => /already been declared|Identifier /.test(message)));
	if (!failures.length) {
		await page.locator('#editor-blocks').click({position: {x: 40, y: 80}});
		await page.keyboard.type('Always');
		await page.evaluate(() => typeof RapierParts === 'undefined' || globalThis.RapierAgentBrowser ? true : RapierParts.need('agent').then(() => true, () => true));
		await page.waitForFunction(async () => (await globalThis.RapierAgentBrowser.snapshot()).text.includes('Always'), null, {timeout: 8000});
	}
} catch (error) {
	failures.push(String(error.message || error).split('\n')[0]);
} finally {
	await browser.close();
	server.close();
}
if (failures.length) {
	for (const failure of failures) console.error('FAIL ' + failure);
	process.exit(1);
}
console.log('ok   the editor opens under --expose-gc');

async function loadChromium() {
	const candidates = [process.env.PLAYWRIGHT_MODULE, process.env.RAPIER_PLAYWRIGHT_MODULE, 'playwright', 'playwright-core',
		'/opt/node22/lib/node_modules/playwright/index.mjs', '/opt/node-tools/node_modules/playwright-core/index.mjs',
		'/tmp/pwtools/node_modules/playwright-core/index.mjs'].filter(Boolean);
	let last;
	for (const name of candidates) {
		try {
			const mod = await import(name);
			const chromium = mod.chromium || mod.default?.chromium;
			if (chromium) return chromium;
		} catch (error) { last = error; }
	}
	throw last || new Error('playwright is not installed');
}
