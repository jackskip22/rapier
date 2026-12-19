import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {compactWidgetModule, stageWidgetAssets, widgetAssetGraph} from './stage-widget-assets.mjs';
import {fakeNativeBridge} from './a32/fake-native-bridge.mjs';
import {stubRuntime, rpc, appsRpc} from './witnesses/_hosted-lib.mjs';
import {chromePath} from './witness.mjs';
import {handleMcp, UI_RESOURCE} from '../mcp/worker.mjs';
import {inspectSVG} from '../images/assets.mjs';
import acorn from '../agent/vendor/acorn.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.svg': 'image/svg+xml',
};

async function tickProof(root) {
	const load = name => import(pathToFileURL(join(root, name)).href);
	const [{createFolder}, {createNativeByteStore, createNativeNotesLocks}, {createWidgetNotes}] = await Promise.all([
		load('notes/folder.mjs'), load('notes/native-store.mjs'), load('notes/widget.mjs'),
	]);
	const files = new Map();
	const open = async () => {
		const bridge = fakeNativeBridge(files), store = createNativeByteStore({call: bridge.call});
		await store.prepare();
		const folder = createFolder({store, locks: createNativeNotesLocks({call: bridge.call}), shared: true,
			channel: {postMessage() {}, addEventListener() {}, removeEventListener() {}, close() {}}});
		return {folder, close: () => { folder.close(); bridge.powerLoss(); }};
	};
	let session = await open();
	try {
		const text = '\ufeff# Tasks\r\n- [ ] Keep words 日本語\r\n- [ ] Second\r\n';
		const note = await session.folder.create(text, 'tasks.md');
		await session.folder.create('# Hidden\n- [ ] Untouched\n', 'hidden.md', {archived: true});
		const original = files.get(note.file).slice(), hidden = files.get('hidden.md').slice();
		const widget = createWidgetNotes(session.folder), snapshot = await widget.snapshot();
		assert.equal(snapshot.notes.length, 1, 'archived note excluded');
		const [first, second] = snapshot.notes[0].checks.map(row => row.action);
		const ticked = await widget.tick(first);
		assert.equal(ticked.already, false);
		assert.equal(ticked.act.revision, 2);
		assert.equal((await widget.tick(first)).already, true, 'duplicate delivery is idempotent');
		await assert.rejects(widget.tick(second), {code: 'changed'}, 'stale snapshot cannot overwrite a newer edit');
		const saved = files.get(note.file).slice();
		const changed = [...original.keys()].filter(i => original[i] !== saved[i]);
		assert.equal(saved.length, original.length);
		assert.equal(changed.length, 1);
		assert.equal(original[changed[0]], 32); assert.equal(saved[changed[0]], 120);
		assert.deepEqual(files.get('hidden.md'), hidden);
		session.close(); session = await open();
		const reopened = await session.folder.readCanonical({file: note.file, id: note.id});
		assert.equal(reopened.text, text.replace('- [ ] Keep', '- [x] Keep'));
		assert.equal(reopened.digest, first.after);
		assert.match(reopened.ledger.sha256, /^[0-9a-f]{64}$/);
		return {text: reopened.text, digest: reopened.digest};
	} finally { session.close(); }
}

async function launchWidgetBrowser(profile) {
	const proc = spawn(chromePath(), [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-background-networking',
		'--disable-field-trial-config',
		'--remote-debugging-port=0',
		'--user-data-dir=' + profile,
		'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe']});
	const wsUrl = await new Promise((ok, no) => {
		let err = '';
		const timer = setTimeout(() => no(new Error('Chromium DevTools timeout\n' + err)), 20000);
		proc.stderr.on('data', chunk => {
			err += String(chunk);
			const m = err.match(/DevTools listening on (ws:\S+)/);
			if (m) { clearTimeout(timer); ok(m[1]); }
		});
		proc.on('exit', code => { clearTimeout(timer); no(new Error('Chromium exited ' + code)); });
	});
	const http = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
	const ws = new WebSocket(wsUrl);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
	let id = 0;
	const pending = new Map();
	ws.onmessage = event => {
		const msg = JSON.parse(event.data);
		if (msg.id && pending.has(msg.id)) {
			const settle = pending.get(msg.id);
			pending.delete(msg.id);
			settle(msg);
		}
	};
	const send = (method, params = {}) => new Promise((ok, no) => {
		const i = ++id;
		pending.set(i, msg => msg.error ? no(new Error(method + ': ' + msg.error.message)) : ok(msg.result));
		ws.send(JSON.stringify({id: i, method, params}));
	});
	return {
		http,
		send,
		async close() {
			try { ws.close(); } catch {}
			if (proc.exitCode === null) {
				proc.kill('SIGKILL');
				await new Promise(ok => proc.once('exit', ok));
			}
		},
	};
}

async function runChatGptWidgetSvgCall({browser, env, hostOrigin, setAppHtml, callArgs, timeoutMs = 60000}) {
	const localize = result => {
		if (result?._meta?.rapier) delete result._meta.rapier.live;
		if (result?._meta?.rapier?.editorTransport) result._meta.rapier.editorTransport.url = hostOrigin + '/editor';
		for (const content of result?.contents || []) {
			if (typeof content.text === 'string') {
				content.text = content.text.replace(
					/globalThis\.RAPIER_ASSET_BASE\s*=\s*[^;]+;/,
					'globalThis.RAPIER_ASSET_BASE = ' + JSON.stringify(hostOrigin + '/editor-assets/') + ';',
				);
			}
		}
		return result;
	};
	const rawResource = (await rpc(env, 'resources/read', {uri: UI_RESOURCE})).result;
	const declaredCsp = structuredClone(rawResource.contents[0]._meta?.ui?.csp || {});
	setAppHtml(localize(rawResource).contents[0].text, declaredCsp);

	const toolResult = (await appsRpc(env, 'tools/call', {name: 'convert', arguments: callArgs})).result;
	assert.equal(toolResult.isError, undefined, JSON.stringify(toolResult));
	assert.equal(toolResult.structuredContent?.outcome, 'converter');
	assert.equal(toolResult.structuredContent?.converted, undefined, 'hosted Door converts nothing on the server');
	assert.equal(JSON.stringify(toolResult).includes('oaiusercontent.com'), false, 'hosted Door never echoes download links');

	const {browserContextId} = await browser.send('Target.createBrowserContext');
	const {targetId} = await browser.send('Target.createTarget', {url: 'about:blank', browserContextId});
	const list = await (await fetch(browser.http + '/json/list')).json();
	const pws = new WebSocket(list.find(t => t.id === targetId).webSocketDebuggerUrl);
	await new Promise((ok, no) => { pws.onopen = ok; pws.onerror = no; });
	let pid = 0;
	const pp = new Map();
	const told = [], receipts = [], downloadSlots = [], exceptions = [];
	const psend = (method, params = {}) => new Promise((ok, no) => {
		const i = ++pid;
		pp.set(i, m => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result));
		pws.send(JSON.stringify({id: i, method, params}));
	});
	const peval = async expr => {
		const r = await psend('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true});
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
		return r.result?.value;
	};
	const postToApp = msg => peval(`document.getElementById('app').contentWindow.postMessage(${JSON.stringify(msg)}, ${JSON.stringify(hostOrigin)})`);

	pws.onmessage = event => {
		const m = JSON.parse(event.data);
		if (m.id && pp.has(m.id)) { const fn = pp.get(m.id); pp.delete(m.id); fn(m); return; }
		if (m.method === 'Runtime.exceptionThrown') {
			exceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || 'exception');
		}
		if (m.method === 'Runtime.bindingCalled' && m.params.name === '__hostBridge') {
			const req = JSON.parse(m.params.payload);
			void (async () => {
				if (req.method === 'ui/notifications/initialized') {
					await postToApp({jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: {arguments: callArgs}});
					await postToApp({jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: toolResult});
					return;
				}
				if (!Object.hasOwn(req, 'id')) return;
				if (req.method === 'ui/update-model-context') {
					told.push(req.params?.content?.[0]?.text || '');
					if (req.params?.structuredContent?.converter) receipts.push(req.params.structuredContent.converter);
				}
				if (req.method === 'ui/download-file') downloadSlots.push(req.params?.downloadIndex);
				const result = req.method === 'ui/initialize'
					? {protocolVersion: '2026-01-26', hostCapabilities: {serverTools: {}, downloadFile: {}}, hostContext: {displayMode: 'inline'}}
					: {};
				await postToApp({jsonrpc: '2.0', id: req.id, result});
			})().catch(err => exceptions.push(err.message));
		}
	};

	try {
		await psend('Page.enable');
		await psend('Runtime.enable');
		await psend('Runtime.addBinding', {name: '__hostBridge'});
		await psend('Page.addScriptToEvaluateOnNewDocument', {
			source: `(() => {
				if (window.parent === window) return;
				const nativeFetch = window.fetch.bind(window);
				window.openai = {
					toolInput: ${JSON.stringify(callArgs)},
					toolOutput: ${JSON.stringify(toolResult.structuredContent || null)},
					widgetState: null,
					setWidgetState: async s => { window.openai.widgetState = s; },
					getFileDownloadUrl: async ({fileId}) => ({
						downloadUrl: "https://sdmntprnorthcentralus.oaiusercontent.com/" + encodeURIComponent(fileId) + "?sig=fresh"
					}),
				};
				window.fetch = (input, init) => {
					const href = typeof input === "string" ? input : input?.url || "";
					if (href.includes(".oaiusercontent.com/")) {
						const id = new URL(href).pathname.slice(1);
						return nativeFetch(${JSON.stringify(hostOrigin + '/__oai-file/')} + id, init);
					}
					return nativeFetch(input, init);
				};
			})();`,
		});

		await psend('Page.navigate', {url: hostOrigin + '/host.html'});
		const navEnd = Date.now() + 5000;
		while (Date.now() < navEnd && !(await peval(`!!document.getElementById('app')`))) {
			await new Promise(r => setTimeout(r, 25));
		}
		await peval(`(() => {
			const f = document.getElementById('app');
			window.__capturedDownloads = [];
			window.addEventListener('message', e => {
				if (e.source !== f.contentWindow || e.origin !== location.origin) return;
				const d = e.data;
				if (d && d.method === 'ui/download-file') {
					const idx = window.__capturedDownloads.push(d.params?.contents?.[0]?.resource || null) - 1;
					__hostBridge(JSON.stringify({jsonrpc: d.jsonrpc, id: d.id, method: d.method, params: {downloadIndex: idx}}));
					return;
				}
				__hostBridge(JSON.stringify(d));
			});
			f.src = ${JSON.stringify(hostOrigin + '/app.html')};
		})()`);

		const deadline = Date.now() + timeoutMs;
		let openModal = null;
		while (Date.now() < deadline) {
			if (receipts.at(-1)?.stage === 'encoded') break;
			if (receipts.at(-1)?.unread?.length) break;
			openModal = await peval(`(() => {
				const d = document.getElementById('app')?.contentDocument;
				const pop = d?.querySelector('dialog[open], .restore-modal-overlay.open');
				return pop ? pop.textContent.replace(/\\s+/g, ' ').trim().slice(0, 180) : null;
			})()`);
			if (openModal) break;
			await new Promise(r => setTimeout(r, 40));
		}

		const encodedTold = told.at(-1) || '';
		const encodedWidgetText = await peval(`document.getElementById('app')?.contentWindow?.openai?.widgetState?.modelContent?.text || ''`);
		let downloadedSvg = null;
		if (await peval(`!!document.getElementById('app')?.contentDocument?.querySelector('.rapier-jxl-view__row-download:not([hidden])')`)) {
			await peval(`document.getElementById('app').contentDocument.querySelector('.rapier-jxl-view__row-download').click()`);
			const dlEnd = Date.now() + 10000;
			while (Date.now() < dlEnd && !downloadSlots.length) await new Promise(r => setTimeout(r, 25));
			if (downloadSlots.length) {
				const idx = downloadSlots[0];
				const meta = await peval(`(() => { const r = window.__capturedDownloads[${idx}]; return r ? {uri: r.uri, mimeType: r.mimeType, len: r.blob.length} : null; })()`);
				if (meta) {
					const step = 1 << 20;
					const parts = [];
					for (let at = 0; at < meta.len; at += step) {
						parts.push(await peval(`window.__capturedDownloads[${idx}].blob.slice(${at}, ${at + step})`));
					}
					downloadedSvg = {
						uri: meta.uri,
						mimeType: meta.mimeType,
						bytes: Buffer.from(parts.join(''), 'base64'),
					};
				}
			}
		}

		return {
			doorText: toolResult.content?.[0]?.text || '',
			doorFiles: toolResult.structuredContent?.files || [],
			declaredCsp,
			openModal,
			encodedTold,
			encodedWidgetText,
			lastReceipt: receipts.at(-1) || null,
			downloadedSvg,
			exceptions,
		};
	} finally {
		pws.close();
		try { await browser.send('Target.closeTarget', {targetId}); } catch {}
		try { await browser.send('Target.disposeBrowserContext', {browserContextId}); } catch {}
	}
}

test('compact modules preserve exports, literals, reflection names and licence notices', async () => {
	const source = '/*! Keep licence */\n// Drop explanation\nexport function named(value) { return {value, text: "two  spaces", raw: String.raw`a\\nb`, match: /a/ig.test(value)}; }';
	const packed = await compactWidgetModule(source, 'fixture.mjs');
	assert(packed.includes('Keep licence'));
	assert(!packed.includes('Drop explanation'));
	const before = await import('data:text/javascript,' + encodeURIComponent(source));
	const after = await import('data:text/javascript,' + encodeURIComponent(packed));
	assert.equal(after.named.name, before.named.name);
	assert.deepEqual(after.named('a'), before.named('a'));
});

test('staged widget keeps its complete module graph and exact durable tick/reopen behavior', async () => {
	const temp = await mkdtemp(join(tmpdir(), 'rapier-widget-package-'));
	try {
		const target = join(temp, 'rapier-widget-assets');
		const receipt = await stageWidgetAssets(target), graph = await widgetAssetGraph();
		assert.equal(receipt.modules, graph.size);
		assert(receipt.bytes < receipt.sourceBytes);
		for (const [name, source] of graph) {
			const notices = text => {
				const comments = [];
				acorn.parse(text, {sourceType: 'module', ecmaVersion: 'latest', onComment: (_, value) => comments.push(value)});
				return comments.filter(value => /^!|@preserve|@license|@cc_on|SPDX-License-Identifier|\bcopyright\b/i.test(value)).sort();
			};
			assert.deepEqual(notices(await readFile(join(target, name), 'utf8')), notices(source), name + ' licence notices');
			const before = await import(pathToFileURL(resolve('tools', '..', name)).href);
			const after = await import(pathToFileURL(join(target, name)).href);
			assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), name + ' exports');
		}
		assert.deepEqual(await tickProof(target), await tickProof(resolve('.')), 'source and shipped widget keep identical durable bytes');
		assert.equal(await readFile(join(target, 'widget.html'), 'utf8'), await readFile('android/widget.html', 'utf8'));
	} finally { await rm(temp, {recursive: true, force: true}); }
});

test('ChatGPT widget traces a PNG logo and a 12 MP photo to SVG on the first call and names the .svg file for the model', async () => {
	const appPath = join(REPO, 'dist/chatgpt/rapier-app.html');
	const assetRoot = join(REPO, 'dist/chatgpt/editor-assets');
	assert.equal(existsSync(appPath), true, 'dist/chatgpt/rapier-app.html must be built');
	const appHtml = readFileSync(appPath, 'utf8');
	const logoBytes = readFileSync(join(REPO, 'images/jxl/photos/graphics/logo.png'));
	const photoBytes = readFileSync(join(REPO, 'images/jxl/v7/jobs/pictures/camera-iphone16.jpg'));
	const wrangler = JSON.parse(readFileSync(join(REPO, 'mcp/wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
	const env = stubRuntime({FILE_DOWNLOAD_ORIGINS: wrangler.vars.FILE_DOWNLOAD_ORIGINS});
	env.ASSETS.fetch = async () => new Response(appHtml, {headers: {'Content-Type': 'text/html; charset=utf-8'}});

	let currentAppHtml = '', currentCsp = {}, hostOrigin = '';
	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.2');
		const assetMatch = /^\/editor-assets\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(u.pathname);
		if (assetMatch && ['GET', 'HEAD'].includes(req.method)) {
			const file = resolve(assetRoot, assetMatch[1]);
			if (dirname(file) !== resolve(assetRoot) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
			res.writeHead(200, {
				'Content-Type': 'text/plain; charset=utf-8',
				'Access-Control-Allow-Origin': '*',
				'Cross-Origin-Resource-Policy': 'cross-origin',
				'X-Content-Type-Options': 'nosniff',
				'Cache-Control': 'no-store',
			});
			res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
			return;
		}
		if (u.pathname === '/editor') {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const body = Buffer.concat(chunks).toString();
			const response = await handleMcp(new Request((env.OAUTH_ORIGIN || 'https://rapier.example') + '/editor', {
				method: req.method,
				headers: req.headers,
				...(body ? {body} : {}),
			}), env);
			res.writeHead(response.status, Object.fromEntries(response.headers));
			res.end(await response.text());
			return;
		}
		if (u.pathname === '/host.html') {
			res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
			res.end('<!doctype html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="app"></iframe>');
			return;
		}
		if (u.pathname === '/app.html') {
			res.writeHead(200, {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'no-store',
				'Content-Security-Policy': [
					`default-src 'self' ${hostOrigin}`,
					`script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${hostOrigin}`,
					`style-src 'self' 'unsafe-inline' ${hostOrigin}`,
					`img-src 'self' data: blob: ${hostOrigin}`,
					`font-src 'self' data: ${hostOrigin}`,
					`connect-src 'self' ${hostOrigin} ${(currentCsp.connectDomains || []).join(' ')}`,
					`worker-src 'self' blob:`,
				].join('; '),
			});
			res.end(currentAppHtml);
			return;
		}
		if (u.pathname === '/__oai-file/file-logo') {
			res.writeHead(200, {'Content-Type': 'image/png', 'Content-Length': String(logoBytes.length), 'Access-Control-Allow-Origin': '*'});
			res.end(logoBytes);
			return;
		}
		if (u.pathname === '/__oai-file/file-photo12mp') {
			res.writeHead(200, {'Content-Type': 'image/jpeg', 'Content-Length': String(photoBytes.length), 'Access-Control-Allow-Origin': '*'});
			res.end(photoBytes);
			return;
		}
		const asset = join(REPO, 'dist/chatgpt', u.pathname.slice(1));
		if (asset.startsWith(join(REPO, 'dist/chatgpt/')) && existsSync(asset) && !statSync(asset).isDirectory()) {
			res.writeHead(200, {'Content-Type': MIME[extname(asset)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
			res.end(readFileSync(asset));
			return;
		}
		res.writeHead(404);
		res.end();
	});
	const bindHost = existsSync('/etc/chromium/policies/managed') || existsSync('/etc/opt/chrome/policies/managed') ? '127.0.0.2' : '127.0.0.1';
	await new Promise(ok => server.listen(0, bindHost, ok));
	hostOrigin = `http://${bindHost}:${server.address().port}`;

	const profile = mkdtempSync(join(tmpdir(), 'rapier-chatgpt-svg-'));
	const browser = await launchWidgetBrowser(profile);
	try {
		const setAppHtml = (html, csp) => { currentAppHtml = html; currentCsp = csp; };

		const logoRun = await runChatGptWidgetSvgCall({
			browser,
			env,
			hostOrigin,
			setAppHtml,
			callArgs: {
				to: 'svg',
				files: [{
					file_id: 'file-logo',
					download_url: 'https://files.oaiusercontent.com/file-logo?sig=1',
					mime_type: 'image/png',
					file_name: 'logo.png',
				}],
			},
		});
		assert.equal(logoRun.openModal, null, `logo trace blocked on modal: ${logoRun.openModal}`);
		assert.equal(logoRun.lastReceipt?.stage, 'encoded', `logo did not settle to encoded: ${JSON.stringify(logoRun.lastReceipt)}`);
		assert.match(logoRun.doorText, /\blogo\.svg\b/, `Door CallToolResult text must name logo.svg: ${logoRun.doorText}`);
		assert.equal(logoRun.doorFiles[0]?.output, 'logo.svg');
		assert.match(logoRun.encodedTold, /\blogo\.svg\b/, `widget model context must name logo.svg: ${logoRun.encodedTold}`);
		assert.match(logoRun.encodedWidgetText, /\blogo\.svg\b/, `widgetState.modelContent must name logo.svg: ${logoRun.encodedWidgetText}`);
		assert.equal(logoRun.lastReceipt?.files?.[0]?.output, 'logo.svg');
		assert.ok(logoRun.downloadedSvg, 'logo SVG download dispatched');
		assert.equal(logoRun.downloadedSvg.mimeType, 'image/svg+xml');
		assert.match(logoRun.downloadedSvg.uri, /\/logo\.svg$/);
		const logoSvgText = logoRun.downloadedSvg.bytes.toString('utf8');
		assert.match(logoSvgText, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
		assert.match(logoSvgText, /\bdata-rapier-traced="1"/);
		assert.match(logoSvgText, /<(?:path|rect|circle|ellipse)\b/);
		assert.deepEqual(inspectSVG(new Uint8Array(logoRun.downloadedSvg.bytes)), {type: 'image/svg+xml', width: 300, height: 200, orientation: 1});
		assert.deepEqual(logoRun.exceptions, []);

		const unnamedRun = await runChatGptWidgetSvgCall({
			browser,
			env,
			hostOrigin,
			setAppHtml,
			callArgs: {
				trace: 'logo',
				files: [{
					file_id: 'file-logo',
					download_url: 'https://files.oaiusercontent.com/file-logo?sig=2',
				}],
			},
		});
		assert.equal(unnamedRun.openModal, null);
		assert.equal(unnamedRun.lastReceipt?.stage, 'encoded');
		assert.match(unnamedRun.doorText, /\bpicture\.svg\b/);
		assert.match(unnamedRun.encodedTold, /\bpicture\.svg\b/);
		assert.ok(unnamedRun.downloadedSvg);
		assert.match(unnamedRun.downloadedSvg.uri, /\/picture\.svg$/);
		assert.deepEqual(inspectSVG(new Uint8Array(unnamedRun.downloadedSvg.bytes)), {type: 'image/svg+xml', width: 300, height: 200, orientation: 1});
		assert.deepEqual(unnamedRun.exceptions, []);

		const photoRun = await runChatGptWidgetSvgCall({
			browser,
			env,
			hostOrigin,
			setAppHtml,
			callArgs: {
				to: 'svg',
				files: [{
					file_id: 'file-photo12mp',
					download_url: 'https://files.oaiusercontent.com/file-photo12mp?sig=3',
					mime_type: 'image/jpeg',
					file_name: 'camera-iphone16.jpg',
				}],
			},
		});
		assert.equal(photoRun.openModal, null, `12 MP photo trace blocked on modal: ${photoRun.openModal}`);
		assert.equal(photoRun.lastReceipt?.stage, 'encoded', `12 MP photo did not settle to encoded: ${JSON.stringify(photoRun.lastReceipt)}`);
		assert.match(photoRun.doorText, /\bcamera-iphone16\.svg\b/, `Door CallToolResult text must name camera-iphone16.svg: ${photoRun.doorText}`);
		assert.equal(photoRun.doorFiles[0]?.output, 'camera-iphone16.svg');
		assert.match(photoRun.encodedTold, /\bcamera-iphone16\.svg\b/, `widget model context must name camera-iphone16.svg: ${photoRun.encodedTold}`);
		assert.match(photoRun.encodedWidgetText, /\bcamera-iphone16\.svg\b/);
		assert.equal(photoRun.lastReceipt?.files?.[0]?.output, 'camera-iphone16.svg');
		assert.ok(photoRun.downloadedSvg, '12 MP photo SVG download dispatched');
		assert.equal(photoRun.downloadedSvg.mimeType, 'image/svg+xml');
		assert.match(photoRun.downloadedSvg.uri, /\/camera-iphone16\.svg$/);
		const photoSvgText = photoRun.downloadedSvg.bytes.toString('utf8');
		assert.match(photoSvgText, /\bdata-rapier-traced="1"/);
		assert.match(photoSvgText, /<path\b/);
		assert.deepEqual(inspectSVG(new Uint8Array(photoRun.downloadedSvg.bytes)), {type: 'image/svg+xml', width: 3024, height: 4032, orientation: 1});
		assert.deepEqual(photoRun.exceptions, []);
	} finally {
		await browser.close();
		server.closeAllConnections?.();
		await new Promise(ok => server.close(ok));
		try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); } catch {}
	}
});
