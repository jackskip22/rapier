// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import '../agent/markdown-server.mjs';
import {unpackGroup} from './packed-group.mjs';
import {
	addMarkdownSignatureBox,
	findMarkdownSignatureBoxes,
	markdownHasEmptySignatureBox,
} from '../signature/box.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(process.env.RAPIER_TEST_BUILT_ROOT || resolve(THIS_DIR, '..'));
const DEFAULT_CHROMIUM = existsSync('/usr/lib/chromium/chromium') ? '/usr/lib/chromium/chromium' : '/usr/bin/chromium';
const CHROMIUM_BIN = process.env.RAPIER_CHROMIUM || DEFAULT_CHROMIUM;
const LIBERATION_DIR = '/usr/share/fonts/truetype/liberation';

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.wasm': 'application/wasm',
};

export function readBuiltSignaturePartBundle(rootDir) {
	const partsDir = join(rootDir, 'parts');
	if (!existsSync(partsDir)) return null;
	const sigFile = readdirSync(partsDir).find(f => /^rapier-signature-[0-9a-f]{16}\.txt$/.test(f));
	if (!sigFile) return null;
	const raw = readFileSync(join(partsDir, sigFile), 'utf8');
	const {bytes} = unpackGroup(raw);
	const spans = new Map();
	let cursor = 0;
	for (const s of raw.matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g)) {
		const len = Number(s[3]);
		spans.set(s[1], bytes.subarray(cursor, cursor + len).toString('utf8'));
		cursor += len;
	}
	const stylesJson = spans.get('rapier-part-signature-styles.json');
	const css = stylesJson ? JSON.parse(stylesJson).map(r => r.css).join('\n') : '';
	const viewJs = spans.get('rapier-part-signature.js') || '';
	const sharedJs = spans.get('rapier-part-signature-shared.js') || '';
	return {sigFile, bytes: Buffer.byteLength(raw), css, viewJs, sharedJs};
}

export function buildSignatureHarnessHtml(rootDir = REPO_ROOT) {
	const builtPart = readBuiltSignaturePartBundle(rootDir);
	const styleLinkOrInline = builtPart
		? `<style id="rapier-signature-style">${builtPart.css}</style>`
		: `<link rel="stylesheet" href="http://localhost/editor/styles/rapier-signature.css">`;
	const loadViewExpr = `import * as rt from 'http://localhost/signature/runtime.mjs';
globalThis.RapierSignatureRuntime = rt;
await new Promise((res, rej) => {
  const s2 = document.createElement('script');
  s2.src = 'http://localhost/signature/view.js';
  s2.onload = res; s2.onerror = () => rej(new Error('Failed loading view.js'));
  document.head.append(s2);
});`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<base href="http://localhost/">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Rapier Signature</title>
<link rel="stylesheet" href="http://localhost/shell/fonts/fonts.css">
<link rel="stylesheet" href="http://localhost/spec/markdown-style.css">
<link rel="stylesheet" href="http://localhost/editor/styles/rapier-app.css">
<link rel="stylesheet" href="http://localhost/editor/styles/rapier-editor.css">
${styleLinkOrInline}
</head>
<body>
<div id="rapier-document" data-view="signature"></div>
<div id="toast-root"></div>
<div id="confirm-overlay" hidden></div>
<div id="sr-live"></div>
<script>
var _rapierSignaturePart = null;
function _rapierPartAvailable() { return true; }
function _rapierPartWait() { return Promise.resolve(true); }
function _rapierPartReady() { return Promise.resolve(true); }
function showToast() {}
function _rapierErrorWords(e, f) { return (e && e.message) || f || 'Error'; }
var rapier = {document: {filename: 'welcome.md', text: ''}};
function _rapierSourceText() { return rapier.document.text; }
async function rapierOpenPlatformPayload(payload) {
  rapier.document.text = payload.text;
  if (payload.name) rapier.document.filename = payload.name;
  return true;
}
async function _rapierCommitSourceProjection(diffs) {
  let s = rapier.document.text;
  for (const d of diffs) s = s.slice(0, d.pos) + d.inserted + s.slice(d.pos + d.removed.length);
  rapier.document.text = s;
  return true;
}
</script>
<script type="module">
import 'http://localhost/agent/markdown-server.mjs';
await new Promise((res, rej) => {
  const s1 = document.createElement('script');
  s1.src = 'http://localhost/signature/door.js';
  s1.onload = res; s1.onerror = () => rej(new Error('Failed loading door.js'));
  document.head.append(s1);
});
${loadViewExpr}
globalThis.__RAPIER_SIG_HARNESS_READY__ = true;
globalThis.__RAPIER_SIG_BUILT_PART__ = ${JSON.stringify(builtPart ? builtPart.sigFile : null)};
</script>
</body>
</html>`;
}

export function resolveLocalResource(rootDir, requestUrl) {
	let url;
	try { url = new URL(requestUrl); } catch (_) { return null; }
	if (url.origin !== 'http://localhost') return null;
	const pathname = decodeURIComponent(url.pathname);
	if (pathname.startsWith('/__fonts/')) {
		const fontFile = join(LIBERATION_DIR, pathname.slice('/__fonts/'.length));
		if (fontFile.startsWith(LIBERATION_DIR) && existsSync(fontFile)) {
			return {code: 200, type: 'font/ttf', bytes: readFileSync(fontFile)};
		}
		return {code: 404, type: 'text/plain', bytes: Buffer.from('Not found font: ' + pathname)};
	}
	const rel = pathname === '/' ? '/rapier.html' : pathname;
	const file = resolve(rootDir, '.' + rel);
	if (!file.startsWith(rootDir) || !existsSync(file)) {
		return {code: 404, type: 'text/plain', bytes: Buffer.from('Not found: ' + pathname)};
	}
	return {
		code: 200,
		type: MIME[extname(file)] || 'application/octet-stream',
		bytes: readFileSync(file),
	};
}

export class CdpBrowser {
	constructor({executable = CHROMIUM_BIN, rootDir = REPO_ROOT} = {}) {
		this.executable = executable;
		this.rootDir = rootDir;
		this.profile = mkdtempSync(join(tmpdir(), 'rapier-sig-cdp-'));
		this.proc = null;
		this.nextId = 0;
		this.pending = new Map();
		this.listeners = new Set();
	}

	async start() {
		const args = [
			'--headless=new',
			'--remote-debugging-pipe',
			'--no-sandbox',
			'--disable-gpu',
			'--disable-dev-shm-usage',
			'--disable-field-trial-config',
			'--hide-scrollbars',
			'--no-first-run',
			'--no-default-browser-check',
			'--disable-background-networking',
			'--disable-extensions',
			'--password-store=basic',
			'--use-mock-keychain',
			'--user-data-dir=' + this.profile,
			'about:blank',
		];
		this.proc = spawn(this.executable, args, {
			detached: true,
			stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
		});
		this.proc.unref();
		this.proc.stderr.on('data', () => {});
		this.proc.on('exit', code => {
			for (const p of this.pending.values()) p.reject(new Error('Chromium exited ' + code));
			this.pending.clear();
		});
		let chunks = [], size = 0;
		this.proc.stdio[4].on('data', chunk => {
			let from = 0;
			while (from < chunk.length) {
				const end = chunk.indexOf(0, from);
				const piece = chunk.subarray(from, end < 0 ? chunk.length : end);
				chunks.push(piece);
				size += piece.length;
				if (end < 0) break;
				const msg = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
				chunks = [];
				size = 0;
				from = end + 1;
				if (msg.id) {
					const p = this.pending.get(msg.id);
					if (p) {
						this.pending.delete(msg.id);
						if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
						else p.resolve(msg.result);
					}
				} else {
					for (const fn of this.listeners) fn(msg);
				}
			}
		});
		await this.call('Browser.getVersion');
		return this;
	}

	call(method, params = {}, sessionId = undefined, timeoutMs = 30000) {
		if (!this.proc || !this.proc.stdio[3] || this.proc.stdio[3].destroyed) {
			return Promise.reject(new Error('CDP pipe closed'));
		}
		const id = ++this.nextId;
		return new Promise((resolvePromise, rejectPromise) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				rejectPromise(new Error('CDP timeout on ' + method));
			}, timeoutMs);
			timer.unref();
			this.pending.set(id, {
				resolve: res => { clearTimeout(timer); resolvePromise(res); },
				reject: err => { clearTimeout(timer); rejectPromise(err); },
			});
			const payload = JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}) + '\0';
			this.proc.stdio[3].write(payload);
		});
	}

	async newPage({width, height, dpr = 2, mobile = false, dark = false}) {
		const {browserContextId} = await this.call('Target.createBrowserContext');
		const {targetId} = await this.call('Target.createTarget', {url: 'about:blank', browserContextId});
		const {sessionId} = await this.call('Target.attachToTarget', {targetId, flatten: true});
		const send = (m, p = {}) => this.call(m, p, sessionId);
		const pageErrors = [];
		const notFound = [];
		const onMsg = msg => {
			if (msg.sessionId !== sessionId) return;
			if (msg.method === 'Runtime.exceptionThrown') {
				const d = msg.params.exceptionDetails;
				pageErrors.push(d.exception?.description || d.text || 'Runtime exception');
			} else if (msg.method === 'Runtime.bindingCalled' && msg.params.name === '__rapierHostDigest') {
				try {
					const req = JSON.parse(msg.params.payload);
					const digest = createHash(req.algorithm.replace('-', '').toLowerCase())
						.update(Buffer.from(req.base64, 'base64'))
						.digest('base64');
					send('Runtime.evaluate', {
						expression: `globalThis.__rapierDigestDone(${req.id}, ${JSON.stringify(digest)})`,
						contextId: msg.params.executionContextId,
					}).catch(() => {});
				} catch (_) {}
			} else if (msg.method === 'Fetch.requestPaused') {
				const {requestId, request} = msg.params;
				const hit = resolveLocalResource(this.rootDir, request.url);
				if (hit) {
					if (hit.code === 404 && !request.url.endsWith('/favicon.ico')) notFound.push(request.url);
					send('Fetch.fulfillRequest', {
						requestId,
						responseCode: hit.code,
						responseHeaders: [
							{name: 'content-type', value: hit.type},
							{name: 'cache-control', value: 'no-store'},
							{name: 'access-control-allow-origin', value: '*'},
						],
						body: hit.bytes.toString('base64'),
					}).catch(() => {});
				} else {
					send('Fetch.continueRequest', {requestId}).catch(() => {});
				}
			}
		};
		this.listeners.add(onMsg);
		await send('Page.enable');
		await send('Runtime.enable');
		await send('Network.enable');
		await send('Network.setBypassServiceWorker', {bypass: true});
		await send('Fetch.enable', {patterns: [{urlPattern: 'http://localhost/*', requestStage: 'Request'}]});
		await send('Runtime.addBinding', {name: '__rapierHostDigest'});
		await send('Emulation.setDeviceMetricsOverride', {
			width,
			height,
			deviceScaleFactor: dpr,
			mobile,
		});
		await send('Emulation.setTouchEmulationEnabled', {
			enabled: mobile,
			maxTouchPoints: mobile ? 5 : 1,
		});
		await send('Emulation.setEmulatedMedia', {
			features: [{name: 'prefers-color-scheme', value: dark ? 'dark' : 'light'}],
		});
		const evaluate = async expression => {
			const res = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
			if (res.exceptionDetails) {
				throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
			}
			return res.result?.value;
		};
		const waitFor = async (predicateExpr, timeoutMs = 15000) => {
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline) {
				if (pageErrors.length) throw new Error('Page error: ' + pageErrors.join('\n') + (notFound.length ? '\n404s: ' + notFound.join(', ') : ''));
				if (await evaluate(`Boolean(${predicateExpr})`)) return;
				await new Promise(r => setTimeout(r, 25));
			}
			throw new Error('Timed out waiting for: ' + predicateExpr + (notFound.length ? '\n404s: ' + notFound.join(', ') : ''));
		};
		return {
			send,
			evaluate,
			waitFor,
			pageErrors,
			notFound,
			rootDir: this.rootDir,
			async screenshot() {
				await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
				const {data} = await send('Page.captureScreenshot', {format: 'png'});
				return Buffer.from(data, 'base64');
			},
			dispose: async () => {
				this.listeners.delete(onMsg);
				await this.call('Target.disposeBrowserContext', {browserContextId}, undefined, 3000).catch(() => {});
			},
		};
	}

	async close() {
		if (this.proc) {
			const pid = this.proc.pid;
			await this.call('Browser.close', {}, undefined, 1500).catch(() => {});
			try { this.proc.stdio[2]?.destroy(); } catch (_) {}
			try { this.proc.stdio[3]?.destroy(); } catch (_) {}
			try { this.proc.stdio[4]?.destroy(); } catch (_) {}
			if (pid) {
				try { process.kill(-pid, 'SIGTERM'); } catch (_) {}
				try { process.kill(pid, 'SIGTERM'); } catch (_) {}
				await new Promise(r => setTimeout(r, 100));
				try { process.kill(-pid, 'SIGKILL'); } catch (_) {}
				try { process.kill(pid, 'SIGKILL'); } catch (_) {}
			}
			this.proc = null;
		}
		for (const p of this.pending.values()) p.reject(new Error('Browser closed'));
		this.pending.clear();
		rmSync(this.profile, {recursive: true, force: true});
	}
}

export function buildAuthorizationPdf({twoBoxes = false} = {}) {
	const lines = [
		'BT /F1 18 Tf 72 706 Td (Tech Support Service Authorization) Tj ET',
		'BT /F1 11 Tf 72 670 Td (Provider: Arian Tech Support) Tj ET',
		'BT /F1 11 Tf 72 648 Td (Scope: Workstation backup verification and encrypted drive handoff.) Tj ET',
		'BT /F1 11 Tf 72 626 Td (Fee: $240 AUD flat rate upon completion.) Tj ET',
		'BT /F1 12 Tf 72 556 Td (Client Signature:) Tj ET',
		'0.75 w 185 554 m 415 554 l S',
	];
	if (twoBoxes) {
		lines.push(
			'BT /F1 12 Tf 72 470 Td (Technician Signed:) Tj ET',
			'0.75 w 195 468 m 415 468 l S'
		);
	}
	const stream = lines.join('\n');
	const objs = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
		'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
		'4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
		`5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
	];
	const header = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
	const parts = [header];
	let len = header.length;
	const offsets = [0];
	for (const o of objs) {
		offsets.push(len);
		const b = Buffer.from(o, 'utf8');
		parts.push(b);
		len += b.length;
	}
	const xrefOffset = len;
	let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) {
		tail += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
	}
	tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	parts.push(Buffer.from(tail, 'utf8'));
	return new Uint8Array(Buffer.concat(parts));
}

export async function buildSupportMarkdown() {
	let md = [
		'# On-Site Support Agreement',
		'',
		'Provider: **Arian Tech Support**',
		'',
		'Authorized work: workstation backup verification and encrypted drive handoff.',
		'',
	].join('\n');
	md = (await addMarkdownSignatureBox(md, {
		id: 'client',
		label: 'Client signature',
		width: 320,
		height: 110,
		layout: {width: 60},
	})).source;
	const assetsSplit = md.indexOf('\n[client');
	const insertPos = assetsSplit > 0 ? assetsSplit : md.length;
	md = md.slice(0, insertPos) + '\nCompletion sign-off:\n' + md.slice(insertPos);
	md = (await addMarkdownSignatureBox(md, {
		id: 'completion',
		label: 'Completion sign-off',
		width: 320,
		height: 110,
		layout: {width: 60},
	})).source;
	return md;
}

export function buildCursivePadStrokes() {
	const kx = 320 / 550, ky = 150 / 250;
	const scaleWaypoints = pts => pts.map(([x, y]) => [Math.round(x * kx * 10) / 10, Math.round(y * ky * 10) / 10]);
	const lerpCurve = (rawWaypoints, startT, totalMs) => {
		const waypoints = scaleWaypoints(rawWaypoints);
		const pts = [];
		for (let i = 0; i < waypoints.length - 1; i++) {
			const p0 = waypoints[Math.max(0, i - 1)];
			const p1 = waypoints[i];
			const p2 = waypoints[i + 1];
			const p3 = waypoints[Math.min(waypoints.length - 1, i + 2)];
			const steps = Math.max(4, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 3));
			for (let s = 0; s < steps; s++) {
				const t = s / steps;
				const t2 = t * t, t3 = t2 * t;
				const x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
				const y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
				const frac = (i + t) / (waypoints.length - 1);
				pts.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(startT + frac * totalMs)]);
			}
		}
		const last = waypoints.at(-1);
		pts.push([last[0], last[1], startT + totalMs]);
		return pts;
	};

	const s1 = lerpCurve([
		[62, 168], [82, 96], [100, 48], [112, 54], [124, 112], [132, 162], [116, 152], [86, 118],
		[118, 108], [148, 116], [156, 146], [168, 122], [178, 148], [192, 122], [204, 148],
		[220, 120], [234, 148], [250, 122], [266, 148], [282, 138],
	], 0, 620);
	const s2 = [
		[Math.round(181 * kx * 10) / 10, Math.round(88 * ky * 10) / 10, 680],
		[Math.round(182.4 * kx * 10) / 10, Math.round(89.2 * ky * 10) / 10, 700],
	];
	const s3 = lerpCurve([
		[318, 156], [326, 86], [334, 54], [346, 94], [358, 122], [374, 84], [386, 52],
		[398, 102], [408, 150], [422, 140],
	], 760, 420);
	const s4 = [
		[Math.round(438 * kx * 10) / 10, Math.round(148 * ky * 10) / 10, 1240],
		[Math.round(439.5 * kx * 10) / 10, Math.round(149 * ky * 10) / 10, 1260],
	];
	const s5 = lerpCurve([
		[78, 182], [190, 177], [340, 173], [478, 168],
	], 1320, 190);

	return [s1, s2, s3, s4, s5];
}

export async function installOfflinePdfPlugin(page) {
	await page.evaluate(`(async () => {
		let pdfApi = null;
		globalThis.RapierPdfPlugin = {
			state: () => ({installed: true, loaded: !!pdfApi, persistent: true, deletable: false, downloading: false, error: '', update: null}),
			checkInstalled: async () => true,
			install: async () => ({installed: true}),
			ensureLoaded: async () => {
				if (!pdfApi) {
					globalThis.pdfjsWorker = await import('http://localhost/dist/plugin-cache/rapier-pdf-build-pdf.worker.mjs');
					pdfApi = await import('http://localhost/dist/plugin-cache/rapier-pdf-build-pdf.mjs');
				}
				return pdfApi;
			},
			createSession: async () => {
				const api = await globalThis.RapierPdfPlugin.ensureLoaded();
				return {
					api,
					worker: null,
					options: {isEvalSupported: false, standardFontDataUrl: 'http://localhost/__fonts/'},
					failure: new Promise(() => {}),
					close() {},
				};
			},
		};
		return true;
	})()`);
}

export async function bootSignaturePage(page, {dark = false} = {}) {
	await page.evaluate(`(() => {
		let seq = 0; const pending = new Map();
		Object.defineProperty(globalThis, '__rapierDigestDone', {value: (id, b64) => {
			const p = pending.get(id); if (!p) return; pending.delete(id);
			p.resolve(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer);
		}});
		if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', {value: Object.freeze({digest: (alg, val) => {
			const name = typeof alg === 'string' ? alg : alg.name;
			const bytes = ArrayBuffer.isView(val) ? new Uint8Array(val.buffer, val.byteOffset, val.byteLength) : new Uint8Array(val);
			let bin = ''; for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
			return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); __rapierHostDigest(JSON.stringify({id, algorithm: name, base64: btoa(bin)})); });
		}})});
		return true;
	})()`);
	const tree = await page.send('Page.getFrameTree');
	await page.send('Page.setDocumentContent', {
		frameId: tree.frameTree.frame.id,
		html: buildSignatureHarnessHtml(page.rootDir),
	});
	await page.waitFor('globalThis.__RAPIER_SIG_HARNESS_READY__ === true && typeof _rapierSignaturePart === "object" && _rapierSignaturePart !== null && _rapierSignaturePart.isOpen()', 15000);
	assert.deepEqual(page.notFound, [], 'zero missing stylesheets or scripts');
	await page.evaluate(`(() => {
		document.body.classList.toggle('light', ${!dark});
		document.documentElement.style.colorScheme = ${dark ? "'dark'" : "'light'"};
		return document.fonts ? document.fonts.ready.then(() => true) : true;
	})()`);
	await installOfflinePdfPlugin(page);
}

export async function drawStrokesOnPad(page, padStrokes) {
	await page.evaluate(`(async () => {
		const pad = document.querySelector('.rapier-signature-sheet-pad');
		if (!pad) throw new Error('Signing pad SVG not found');
		const rect = pad.getBoundingClientRect();
		const strokes = ${JSON.stringify(padStrokes)};
		for (let s = 0; s < strokes.length; s++) {
			const pts = strokes[s];
			const toClient = p => ({
				clientX: rect.left + (p[0] / 320) * rect.width,
				clientY: rect.top + (p[1] / 150) * rect.height,
			});
			const first = toClient(pts[0]);
			pad.dispatchEvent(new PointerEvent('pointerdown', {
				bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
				...first,
			}));
			for (let i = 1; i < pts.length; i++) {
				const cur = toClient(pts[i]);
				pad.dispatchEvent(new PointerEvent('pointermove', {
					bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
					...cur,
				}));
			}
			const last = toClient(pts.at(-1));
			pad.dispatchEvent(new PointerEvent('pointerup', {
				bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
				...last,
			}));
		}
		await new Promise(r => requestAnimationFrame(r));
		return true;
	})()`);
}

if (process.env.RAPIER_NO_AUTORUN !== '1' && process.env.RAPIER_SKIP_JOURNEY_TESTS !== '1') {
	test('PDF signing journey on phone (390x844) and desktop (1280x800): full-width phone page, two-finger pinch zoom + tap at zoom, pad sheet Undo/Clear/Sign, NEXT/DONE bar, aspect-preserving fit, auto-advance, and valid signed PDF', async () => {
		const builtBundle = readBuiltSignaturePartBundle(REPO_ROOT);
		if (builtBundle) {
			assert.ok(builtBundle.css.includes('.rapier-signature-sheet-wrap'), 'built signature part carries signing pad sheet styles');
			assert.ok(builtBundle.viewJs.includes('SIGN'), 'built signature part carries SIGN pad action in view.js');
			assert.ok(builtBundle.sharedJs.length > 1000, 'built signature part carries RapierSignatureRuntime');
		}
		const browser = await new CdpBrowser({rootDir: REPO_ROOT}).start();
		const tmpDir = mkdtempSync(join(tmpdir(), 'rapier-sig-journey-'));
		try {
			const phone = await browser.newPage({width: 390, height: 844, dpr: 2, mobile: true, dark: false});
			try {
				await bootSignaturePage(phone, {dark: false});
				const pdfB64 = Buffer.from(buildAuthorizationPdf({twoBoxes: false})).toString('base64');
				await phone.evaluate(`(async () => {
					const bin = Uint8Array.from(atob(${JSON.stringify(pdfB64)}), c => c.charCodeAt(0));
					await _rapierSignaturePart.openPdf(bin, 'authorization.pdf');
				})()`);

				const initialCheck = await phone.evaluate(`(() => {
					const pageEl = document.querySelector('.rapier-signature-page');
					const boxEl = document.querySelector('.rapier-signature-box');
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					const pageRect = pageEl.getBoundingClientRect();
					const boxRect = boxEl.getBoundingClientRect();
					const cs = getComputedStyle(boxEl);
					return {
						padOpen: _rapierSignaturePart.isPadOpen(),
						barText: barBtn.textContent,
						barState: barBtn.dataset.state,
						pageLeft: pageRect.left,
						pageWidth: pageRect.width,
						boxCount: _rapierSignaturePart.boxes().length,
						hasLabelEl: !!boxEl.querySelector('.rapier-signature-label'),
						hasCtaEl: !!boxEl.querySelector('.rapier-signature-cta'),
						hasLineEl: !!boxEl.querySelector('line, .rapier-signature-rule'),
						hasInBoxTools: !!boxEl.querySelector('.rapier-signature-sheet-btn, .rapier-signature-tools'),
						boxText: boxEl.textContent,
						borderRadius: cs.borderRadius,
						boxShadow: cs.boxShadow,
						borderTopWidth: cs.borderTopWidth,
						boxHeight: boxRect.height,
					};
				})()`);

				assert.equal(initialCheck.padOpen, false, 'pad is closed until a box is tapped');
				assert.equal(initialCheck.barText, 'NEXT', 'bar reads NEXT while boxes remain unsigned');
				assert.equal(initialCheck.barState, 'next');
				assert.equal(initialCheck.pageLeft, 0, 'PDF page starts flush at left edge on phone');
				assert.ok(initialCheck.pageWidth >= 375 && initialCheck.pageWidth <= 390, `PDF page fits phone width (${initialCheck.pageWidth}px)`);
				assert.equal(initialCheck.boxCount, 1, 'detected 1 PDF signature box');
				assert.equal(initialCheck.hasLabelEl, false, 'PDF box carries no text label of ours');
				assert.equal(initialCheck.hasCtaEl, false, 'PDF box carries no SIGN CTA text over the document');
				assert.equal(initialCheck.hasLineEl, false, 'PDF box draws no line over the PDF signature line');
				assert.equal(initialCheck.hasInBoxTools, false, 'no action buttons sit inside the document box');
				assert.equal(initialCheck.boxText, '', 'PDF box contains zero text characters');
				assert.equal(initialCheck.borderRadius, '0px', 'flat box with square corners');
				assert.equal(initialCheck.boxShadow, 'none', 'zero drop shadows');
				assert.equal(initialCheck.borderTopWidth, '0px', 'zero borders/outlines');

				const zoomInfo = await phone.evaluate(`(async () => {
					const stage = document.querySelector('.rapier-signature-stage');
					const mkTouch = (id, x, y) => new Touch({identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y});
					const fire = (type, list) => {
						stage.dispatchEvent(new TouchEvent(type, {
							bubbles: true,
							cancelable: true,
							touches: list,
							targetTouches: list,
							changedTouches: list.length ? list : [mkTouch(1, 195, 260)],
						}));
					};
					fire('touchstart', [mkTouch(1, 155, 260), mkTouch(2, 235, 260)]);
					fire('touchmove', [mkTouch(1, 140, 260), mkTouch(2, 250, 260)]);
					fire('touchmove', [mkTouch(1, 85, 260), mkTouch(2, 305, 260)]);
					fire('touchend', []);
					await new Promise(r => setTimeout(r, 350));
					const pageRect = document.querySelector('.rapier-signature-page').getBoundingClientRect();
					const boxEl = document.querySelector('.rapier-signature-box');
					boxEl.scrollIntoView({block: 'center', inline: 'center'});
					const boxRect = boxEl.getBoundingClientRect();
					const hit = document.elementFromPoint(boxRect.left + boxRect.width / 2, boxRect.top + boxRect.height / 2);
					const hitBox = hit?.closest('.rapier-signature-box') === boxEl;
					boxEl.click();
					return {
						zoom: _rapierSignaturePart.zoom(),
						zoomedPageWidth: pageRect.width,
						hitBox,
						padOpenedAtZoom: _rapierSignaturePart.isPadOpen(),
					};
				})()`);

				assert.ok(zoomInfo.zoom > 1.8, `two-finger pinch zoomed PDF page (got zoom=${zoomInfo.zoom})`);
				assert.ok(zoomInfo.zoomedPageWidth > 700, `zoomed PDF page width expanded (${zoomInfo.zoomedPageWidth}px)`);
				assert.equal(zoomInfo.hitBox, true, 'zoomed signature box is hit-testable on screen');
				assert.equal(zoomInfo.padOpenedAtZoom, true, 'tapping a box works while zoomed in');

				const padMetrics = await phone.evaluate(`(() => {
					const sheetWrap = document.querySelector('.rapier-signature-sheet-wrap');
					const sheet = document.querySelector('.rapier-signature-sheet');
					const pad = document.querySelector('.rapier-signature-sheet-pad');
					const undo = document.querySelector('[data-action="signature-undo"]');
					const clear = document.querySelector('[data-action="signature-clear"]');
					const place = document.querySelector('[data-action="signature-place"]');
					const sr = sheet.getBoundingClientRect();
					const pr = pad.getBoundingClientRect();
					const cs = getComputedStyle(sheet);
					return {
						sheetWrapOpen: !sheetWrap.hidden,
						sheetLeft: sr.left,
						sheetWidth: sr.width,
						padWidth: pr.width,
						padHeight: pr.height,
						undoDisabled: undo.disabled,
						clearDisabled: clear.disabled,
						placeDisabled: place.disabled,
						placeText: place.textContent,
						borderRadius: cs.borderRadius,
						boxShadow: cs.boxShadow,
					};
				})()`);

				assert.equal(padMetrics.sheetWrapOpen, true);
				assert.equal(padMetrics.sheetLeft, 0);
				assert.equal(padMetrics.sheetWidth, 390, 'signing pad sheet is full width on a phone');
				assert.ok(padMetrics.padHeight >= 165, `signing pad gives comfortable finger height (${padMetrics.padHeight}px)`);
				assert.equal(padMetrics.undoDisabled, true);
				assert.equal(padMetrics.clearDisabled, true);
				assert.equal(padMetrics.placeDisabled, true);
				assert.equal(padMetrics.placeText, 'SIGN');
				assert.equal(padMetrics.borderRadius, '0px');
				assert.equal(padMetrics.boxShadow, 'none');

				const cursive = buildCursivePadStrokes();
				await drawStrokesOnPad(phone, cursive);

				const afterUndoAndClear = await phone.evaluate(`(() => {
					const countPaths = () => document.querySelectorAll('.rapier-signature-sheet-pad path').length;
					const beforeUndo = countPaths();
					document.querySelector('[data-action="signature-undo"]').click();
					const afterUndo = countPaths();
					document.querySelector('[data-action="signature-clear"]').click();
					const afterClear = countPaths();
					return {
						beforeUndo,
						afterUndo,
						afterClear,
						placeDisabledAfterClear: document.querySelector('[data-action="signature-place"]').disabled,
					};
				})()`);
				assert.equal(afterUndoAndClear.beforeUndo, cursive.length);
				assert.equal(afterUndoAndClear.afterUndo, cursive.length - 1, 'Undo removes the last stroke on the pad');
				assert.equal(afterUndoAndClear.afterClear, 0, 'Clear removes all strokes on the pad');
				assert.equal(afterUndoAndClear.placeDisabledAfterClear, true);

				await drawStrokesOnPad(phone, cursive);
				const placedCheck = await phone.evaluate(`(() => {
					const padPaths = [...document.querySelectorAll('.rapier-signature-sheet-pad path')];
					let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
					for (const p of padPaths) {
						for (const m of p.getAttribute('d').matchAll(/(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)/g)) {
							const x = Number(m[1]), y = Number(m[2]);
							pMinX = Math.min(pMinX, x); pMinY = Math.min(pMinY, y);
							pMaxX = Math.max(pMaxX, x); pMaxY = Math.max(pMaxY, y);
						}
					}
					const padAspect = (pMaxX - pMinX) / Math.max(1, pMaxY - pMinY);

					document.querySelector('[data-action="signature-place"]').click();

					const boxSvg = document.querySelector('.rapier-signature-box .rapier-signature-pad');
					const boxPaths = [...boxSvg.querySelectorAll('path')];
					let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
					for (const p of boxPaths) {
						for (const m of p.getAttribute('d').matchAll(/(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)/g)) {
							const x = Number(m[1]), y = Number(m[2]);
							bMinX = Math.min(bMinX, x); bMinY = Math.min(bMinY, y);
							bMaxX = Math.max(bMaxX, x); bMaxY = Math.max(bMaxY, y);
						}
					}
					const boxAspect = (bMaxX - bMinX) / Math.max(1, bMaxY - bMinY);
					const vb = boxSvg.getAttribute('viewBox').split(' ').map(Number);
					const boxInfo = _rapierSignaturePart.boxes()[0];
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					return {
						padClosedAfterLastBox: !_rapierSignaturePart.isPadOpen(),
						barTextAfterSign: barBtn.textContent,
						barStateAfterSign: barBtn.dataset.state,
						boxSigned: boxInfo.signed,
						pathCount: boxPaths.length,
						padAspect,
						boxAspect,
						fitsInsideBox: bMinX >= -2 && bMinY >= -2 && bMaxX <= vb[2] + 2 && bMaxY <= vb[3] + 2,
						viewAspectMatchesPdfBox: Math.abs((vb[2] / vb[3]) - (boxInfo.width / boxInfo.height)) < 0.03,
					};
				})()`);

				assert.equal(placedCheck.padClosedAfterLastBox, true, 'pad closes once the last empty box is placed');
				assert.equal(placedCheck.barTextAfterSign, 'DONE', 'bar flips to DONE once every box is signed');
				assert.equal(placedCheck.barStateAfterSign, 'done');
				assert.equal(placedCheck.boxSigned, true);
				assert.equal(placedCheck.pathCount, cursive.length);
				assert.equal(placedCheck.fitsInsideBox, true, 'placed signature fits cleanly inside target box bounds');
				assert.equal(placedCheck.viewAspectMatchesPdfBox, true, 'PDF box viewBox matches physical PDF box aspect ratio');
				assert.ok(
					Math.abs(placedCheck.padAspect - placedCheck.boxAspect) / placedCheck.padAspect < 0.08,
					`placed signature preserves aspect ratio (pad=${placedCheck.padAspect.toFixed(3)}, box=${placedCheck.boxAspect.toFixed(3)})`
				);

				const savedPdfB64 = await phone.evaluate(`(async () => {
					await _rapierSignaturePart.done();
					const saved = _rapierSignaturePart.lastSavedPdf();
					let bin = '';
					for (let i = 0; i < saved.bytes.length; i += 16384) {
						bin += String.fromCharCode(...saved.bytes.subarray(i, i + 16384));
					}
					return {name: saved.name, b64: btoa(bin)};
				})()`);
				assert.equal(savedPdfB64.name, 'authorization-signed.pdf');
				const signedBytes = Buffer.from(savedPdfB64.b64, 'base64');
				const origBytes = Buffer.from(pdfB64, 'base64');
				assert.ok(signedBytes.length > origBytes.length);
				assert.equal(Buffer.compare(signedBytes.subarray(0, origBytes.length), origBytes), 0, 'incremental PDF prefix intact');
				const signedPath = join(tmpDir, 'authorization-signed.pdf');
				writeFileSync(signedPath, signedBytes);
				execFileSync('/usr/bin/qpdf', ['--check', signedPath], {stdio: 'pipe'});
			} finally {
				await phone.dispose();
			}

			const desktop = await browser.newPage({width: 1280, height: 800, dpr: 2, mobile: false, dark: true});
			try {
				await bootSignaturePage(desktop, {dark: true});
				const pdf2B64 = Buffer.from(buildAuthorizationPdf({twoBoxes: true})).toString('base64');
				await desktop.evaluate(`(async () => {
					const bin = Uint8Array.from(atob(${JSON.stringify(pdf2B64)}), c => c.charCodeAt(0));
					await _rapierSignaturePart.openPdf(bin, 'two-party.pdf');
				})()`);

				const boxesBefore = await desktop.evaluate(`_rapierSignaturePart.boxes()`);
				assert.equal(boxesBefore.length, 2, 'detected 2 signature lines on desktop PDF');

				const deskPad = await desktop.evaluate(`(() => {
					const barBefore = document.querySelector('.rapier-signature-bar-btn').textContent;
					document.querySelectorAll('.rapier-signature-box')[0].click();
					const sr = document.querySelector('.rapier-signature-sheet').getBoundingClientRect();
					return {
						barBefore,
						padOpen: _rapierSignaturePart.isPadOpen(),
						activeId: _rapierSignaturePart.activeId(),
						sheetWidth: sr.width,
						centered: Math.abs((sr.left + sr.width / 2) - 640) <= 2,
					};
				})()`);
				assert.equal(deskPad.barBefore, 'NEXT');
				assert.equal(deskPad.padOpen, true);
				assert.equal(deskPad.activeId, boxesBefore[0].id);
				assert.equal(deskPad.sheetWidth, 640, 'signing pad sheet is 640px wide on desktop');
				assert.equal(deskPad.centered, true, 'signing pad sheet is centered horizontally on desktop');

				await drawStrokesOnPad(desktop, buildCursivePadStrokes());
				const afterFirstPlace = await desktop.evaluate(`(() => {
					document.querySelector('[data-action="signature-place"]').click();
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					return {
						padStillOpen: _rapierSignaturePart.isPadOpen(),
						nextActiveId: _rapierSignaturePart.activeId(),
						barText: barBtn.textContent,
						boxes: _rapierSignaturePart.boxes(),
					};
				})()`);
				assert.equal(afterFirstPlace.boxes[0].signed, true);
				assert.equal(afterFirstPlace.padStillOpen, true, 'next empty box opens in the pad automatically');
				assert.equal(afterFirstPlace.nextActiveId, boxesBefore[1].id, 'pad advanced to second empty box by itself');
				assert.equal(afterFirstPlace.barText, 'NEXT', 'bar stays NEXT while second box is unsigned');

				await drawStrokesOnPad(desktop, buildCursivePadStrokes().slice(0, 3));
				const afterSecondPlace = await desktop.evaluate(`(() => {
					document.querySelector('[data-action="signature-place"]').click();
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					return {
						padOpen: _rapierSignaturePart.isPadOpen(),
						barText: barBtn.textContent,
						barState: barBtn.dataset.state,
						boxes: _rapierSignaturePart.boxes(),
					};
				})()`);
				assert.equal(afterSecondPlace.padOpen, false, 'pad closes once all boxes are signed');
				assert.equal(afterSecondPlace.barText, 'DONE', 'bar shows DONE once all boxes are signed');
				assert.equal(afterSecondPlace.barState, 'done');
				assert.equal(afterSecondPlace.boxes.every(b => b.signed), true);
			} finally {
				await desktop.dispose();
			}
		} finally {
			rmSync(tmpDir, {recursive: true, force: true});
			await browser.close();
		}
	});

	test('Markdown signing journey on phone (390x844): boxes keep SIGN CTA, rule, and label under rule, pad signs Box 1, auto-advances to Box 2, flips NEXT to DONE, and commits signed offline SVGs', async () => {
		const browser = await new CdpBrowser({rootDir: REPO_ROOT}).start();
		try {
			const mdSource = await buildSupportMarkdown();
			const phone = await browser.newPage({width: 390, height: 844, dpr: 2, mobile: true, dark: false});
			try {
				await bootSignaturePage(phone, {dark: false});
				await phone.evaluate(`(async () => {
					await rapierOpenPlatformPayload({text: ${JSON.stringify(mdSource)}, name: 'signature-support.md', transient: true});
					await _rapierSignaturePart.openMarkdown({autoDetected: false});
				})()`);

				const mdLayout = await phone.evaluate(`(() => {
					const boxes = [...document.querySelectorAll('.rapier-signature-box')];
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					return {
						barText: barBtn.textContent,
						barState: barBtn.dataset.state,
						boxes: boxes.map(el => {
							const rule = el.querySelector('.rapier-signature-rule').getBoundingClientRect();
							const label = el.querySelector('.rapier-signature-label').getBoundingClientRect();
							const cta = el.querySelector('.rapier-signature-cta');
							return {
								ctaText: cta?.textContent || '',
								labelText: el.querySelector('.rapier-signature-label').textContent,
								labelBelowRule: label.top >= rule.bottom - 0.5,
								hasInBoxTools: !!el.querySelector('.rapier-signature-sheet-btn, .rapier-signature-tools'),
							};
						}),
					};
				})()`);
				assert.equal(mdLayout.barText, 'NEXT');
				assert.equal(mdLayout.barState, 'next');
				assert.equal(mdLayout.boxes.length, 2);
				assert.equal(mdLayout.boxes[0].ctaText, 'SIGN');
				assert.equal(mdLayout.boxes[1].ctaText, 'SIGN');
				assert.equal(mdLayout.boxes[0].labelText, 'Client signature');
				assert.equal(mdLayout.boxes[1].labelText, 'Completion sign-off');
				assert.equal(mdLayout.boxes[0].labelBelowRule, true, 'Markdown box 1 keeps label under the line');
				assert.equal(mdLayout.boxes[1].labelBelowRule, true, 'Markdown box 2 keeps label under the line');
				assert.equal(mdLayout.boxes[0].hasInBoxTools, false);
				assert.equal(mdLayout.boxes[1].hasInBoxTools, false);

				await phone.evaluate(`document.querySelector('.rapier-signature-bar-btn').click()`);
				assert.equal(await phone.evaluate(`_rapierSignaturePart.isPadOpen()`), true);
				assert.equal(await phone.evaluate(`_rapierSignaturePart.activeId()`), 'client');

				await drawStrokesOnPad(phone, buildCursivePadStrokes());
				await phone.evaluate(`document.querySelector('[data-action="signature-place"]').click()`);

				assert.equal(await phone.evaluate(`_rapierSignaturePart.isPadOpen()`), true);
				assert.equal(await phone.evaluate(`_rapierSignaturePart.activeId()`), 'completion');

				await drawStrokesOnPad(phone, buildCursivePadStrokes().slice(0, 4));
				const afterSecond = await phone.evaluate(`(() => {
					document.querySelector('[data-action="signature-place"]').click();
					const barBtn = document.querySelector('.rapier-signature-bar-btn');
					const ctaDisplay = getComputedStyle(document.querySelector('.rapier-signature-box .rapier-signature-cta')).display;
					return {
						padOpen: _rapierSignaturePart.isPadOpen(),
						barText: barBtn.textContent,
						barState: barBtn.dataset.state,
						ctaDisplay,
					};
				})()`);
				assert.equal(afterSecond.padOpen, false);
				assert.equal(afterSecond.barText, 'DONE');
				assert.equal(afterSecond.barState, 'done');
				assert.equal(afterSecond.ctaDisplay, 'none', 'SIGN CTA hides once Markdown box is signed');

				await phone.evaluate(`document.querySelector('.rapier-signature-bar-btn').click()`);
				await phone.waitFor('!_rapierSignaturePart.isOpen()', 10000);
				const committedMd = await phone.evaluate(`_rapierSourceText()`);

				assert.equal(markdownHasEmptySignatureBox(committedMd), false, 'no empty signature boxes remain after Done');
				const savedBoxes = findMarkdownSignatureBoxes(committedMd);
				assert.equal(savedBoxes.length, 2);
				assert.equal(savedBoxes[0].box.signed, true);
				assert.equal(savedBoxes[1].box.signed, true);
				assert.equal(savedBoxes[0].box.strokes.length, 5);
				assert.equal(savedBoxes[1].box.strokes.length, 4);
			} finally {
				await phone.dispose();
			}
		} finally {
			await browser.close();
		}
	});
}
