// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROMIUM_BIN = process.env.RAPIER_CHROMIUM || process.env.RAPIER_CHROME || ['/opt/pw-browsers/chromium', '/usr/lib/chromium/chromium', '/usr/bin/chromium'].find(existsSync) || '/usr/bin/chromium';

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
};

test('/signature accepts pasted Markdown documents on the empty surface and ignores paste while pad is open', async () => {
	const harnessHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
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
var RapierTextCodec = {
  async readDocumentRecord(file) {
    const text = await file.text();
    return {text, bytes: new TextEncoder().encode(text).byteLength, bom: false, encoding: 'utf-8'};
  }
};
async function rapierOpenPlatformPayload(payload) {
  rapier.document.text = payload.text || '';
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
import '/agent/markdown-server.mjs';
await new Promise((res, rej) => {
  const s1 = document.createElement('script');
  s1.src = '/signature/door.js';
  s1.onload = res; s1.onerror = () => rej(new Error('Failed loading door.js'));
  document.head.append(s1);
});
const rt = await import('/signature/runtime.mjs');
globalThis.RapierSignatureRuntime = rt;
await new Promise((res, rej) => {
  const s2 = document.createElement('script');
  s2.src = '/signature/view.js';
  s2.onload = res; s2.onerror = () => rej(new Error('Failed loading view.js'));
  document.head.append(s2);
});
window.__sigReady = true;
</script></body></html>`;

	const server = createServer((req, res) => {
		const pathname = new URL(req.url, 'http://rapier.local').pathname;
		if (pathname === '/' || pathname === '/signature') {
			res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
			res.end(harnessHtml);
			return;
		}
		const disk = resolve(REPO_ROOT, '.' + pathname);
		if (!disk.startsWith(REPO_ROOT) || !existsSync(disk)) {
			res.writeHead(404); res.end('not found'); return;
		}
		res.writeHead(200, {'content-type': MIME[extname(disk)] || 'application/octet-stream'});
		res.end(readFileSync(disk));
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	const port = server.address().port;
	const userDataDir = mkdtempSync(join(tmpdir(), 'rapier-sig-paste-'));
	const proc = spawn(CHROMIUM_BIN, [
		'--headless=new', '--no-sandbox', '--disable-gpu',
		'--host-resolver-rules=MAP rapier.local 127.0.0.1',
		`--unsafely-treat-insecure-origin-as-secure=http://rapier.local:${port}`,
		`--user-data-dir=${userDataDir}`, '--remote-debugging-port=0', 'about:blank',
	], {stdio: ['ignore', 'ignore', 'pipe']});

	let ws;
	try {
		const wsUrl = await new Promise((resolve, reject) => {
			let err = '';
			const timer = setTimeout(() => reject(new Error('CDP timeout: ' + err)), 15000);
			proc.stderr.on('data', chunk => {
				err += chunk.toString();
				const m = err.match(/DevTools listening on (ws:\/\/[^\s]+)/);
				if (m) { clearTimeout(timer); resolve(m[1]); }
			});
		});
		const baseUrl = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
		const target = await (await fetch(`${baseUrl}/json/new?${encodeURIComponent(`http://rapier.local:${port}/signature`)}`, {method: 'PUT'})).json();
		ws = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
		let seq = 0;
		const pending = new Map();
		const pageErrors = [];
		ws.onmessage = ev => {
			const msg = JSON.parse(ev.data);
			if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params?.exceptionDetails?.text || 'exception');
			if (msg.id && pending.has(msg.id)) {
				const p = pending.get(msg.id);
				pending.delete(msg.id);
				if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
			}
		};
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const id = ++seq;
			pending.set(id, {resolve, reject});
			ws.send(JSON.stringify({id, method, params}));
		});
		const evalJs = async expr => (await send('Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: true})).result?.value;

		await send('Page.enable');
		await send('Runtime.enable');
		for (let i = 0; i < 80; i++) {
			if (await evalJs(`window.__sigReady === true && _rapierSignaturePart?.isOpen?.() === true`)) break;
			await new Promise(r => setTimeout(r, 50));
		}
		assert.deepEqual(pageErrors, [], 'harness boot errors: ' + pageErrors.join('; '));
		assert.equal(await evalJs(`_rapierSignaturePart?.isOpen?.()`), true, '/signature surface must be open');
		assert.equal(await evalJs(`_rapierSignaturePart.mode()`), 'empty');

		await evalJs(`(() => {
			const dt = new DataTransfer();
			dt.setData('text/plain', '# Consulting Agreement\\n\\nScope of work.\\n\\nClient Signature: ___________________\\n');
			const ev = new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true});
			window.dispatchEvent(ev);
		})()`);

		for (let i = 0; i < 40; i++) {
			if (await evalJs(`_rapierSignaturePart.mode() === 'markdown'`)) break;
			await new Promise(r => setTimeout(r, 50));
		}

		const afterPaste = await evalJs(`({
			mode: _rapierSignaturePart.mode(),
			boxes: _rapierSignaturePart.boxes().length,
			filename: rapier.document.filename,
			hasHeading: rapier.document.text.includes('Consulting Agreement'),
		})`);
		assert.equal(afterPaste.mode, 'markdown', 'pasting Markdown into /signature must enter markdown signing mode');
		assert.ok(afterPaste.boxes >= 1, 'pasted Markdown signature line must produce a signature box');
		assert.equal(afterPaste.hasHeading, true);

		await evalJs(`document.querySelector('.rapier-signature-box')?.click()`);
		await new Promise(r => setTimeout(r, 80));
		await evalJs(`(() => {
			const dt = new DataTransfer();
			dt.setData('text/plain', '# Intruder Document\\n');
			window.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
		})()`);
		await new Promise(r => setTimeout(r, 100));
		assert.equal(await evalJs(`rapier.document.text.includes('Intruder Document')`), false, 'paste while pad is open must not replace document');
	} finally {
		try { ws?.close(); } catch (_) {}
		try { proc.kill('SIGKILL'); } catch (_) {}
		await new Promise(r => server.close(r));
		try { rmSync(userDataDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}); } catch (_) {}
	}
});
