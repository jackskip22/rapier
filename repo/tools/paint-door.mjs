// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {join, resolve, extname} from 'node:path';
import {createRequire} from 'node:module';

const {chromium} = createRequire(process.env.PLAYWRIGHT_ROOT ? join(process.env.PLAYWRIGHT_ROOT, '/') : '/opt/node22/lib/node_modules/')('playwright');

const args = process.argv.slice(2), shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? resolve(args.splice(shotsAt, 2)[1]) : null;
const root = resolve(args[0] || '.');
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json'};
const server = createServer(async (request, response) => {
	const path = new URL(request.url, 'http://x').pathname;
	const file = /^\/(paint|watercolor|draw|notes)\/?$/.test(path) ? 'door-' + path.replace(/\//g, '') + '.html' : path === '/' ? 'index.html' : path.slice(1);
	try { const bytes = await readFile(join(root, file)); response.writeHead(200, {'content-type': types[extname(file)] || 'application/octet-stream'}); response.end(bytes); }
	catch (_) { response.writeHead(404); response.end(); }
}).listen(0, '127.0.0.1');
await new Promise(done => server.once('listening', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader']});
const failures = [];
async function firstTool(webgpu, viewport, scheme, shot) {
	const context = await browser.newContext({viewport, deviceScaleFactor: 1, colorScheme: scheme, hasTouch: viewport.width < 600, isMobile: viewport.width < 600, serviceWorkers: 'block'});
	const page = await context.newPage();
	await page.addInitScript(webgpu => {
		if (webgpu) globalThis.__rapierWaterSoftwareTest = true;
		else Object.defineProperty(Navigator.prototype, 'gpu', {configurable: true, get: () => undefined});
	}, webgpu);
	await page.goto(origin + '/paint');
	await page.waitForFunction(() => globalThis._rapierDrawPart?.state?.open === true, null, {timeout: 120000});
	await page.waitForTimeout(1500);
	const tool = await page.evaluate(() => globalThis._rapierDrawPart.state.tool);
	if (shot) await page.screenshot({path: join(shots, shot)});
	await context.close();
	return tool;
}
try {
	if (shots) await mkdir(shots, {recursive: true});
	for (const [webgpu, want] of [[true, 'water'], [false, 'paint']]) {
		const tool = await firstTool(webgpu, {width: 390, height: 844}, 'light', shots && (webgpu ? 'webgpu' : 'no-webgpu') + '-phone-light.png');
		console.log((tool === want ? 'PASS' : 'FAIL') + ' /paint ' + (webgpu ? 'with' : 'without') + ' WebGPU opens on ' + tool);
		if (tool !== want) failures.push(tool);
		if (shots) for (const [viewport, size] of [[{width: 390, height: 844}, 'phone'], [{width: 1440, height: 900}, 'desktop']]) for (const scheme of ['light', 'dark']) {
			if (size === 'phone' && scheme === 'light') continue;
			await firstTool(webgpu, viewport, scheme, (webgpu ? 'webgpu' : 'no-webgpu') + '-' + size + '-' + scheme + '.png');
		}
	}
} finally { await browser.close(); server.close(); }
process.exit(failures.length ? 1 : 0);
