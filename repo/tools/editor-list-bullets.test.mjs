// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.woff2': 'font/woff2',
	'.wasm': 'application/wasm',
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function findChrome() {
	if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
	for (const candidate of [
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/usr/bin/google-chrome',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	]) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

async function startServer(host) {
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, `http://${host}`);
			const rel = decodeURIComponent(url.pathname === '/' ? '/rapier.html' : url.pathname);
			const filePath = resolve(ROOT, '.' + rel);
			if (!filePath.startsWith(ROOT)) {
				res.writeHead(403).end();
				return;
			}
			const info = await stat(filePath);
			if (!info.isFile()) {
				res.writeHead(404).end();
				return;
			}
			const body = await readFile(filePath);
			res.writeHead(200, {
				'content-type': MIME[extname(filePath)] || 'application/octet-stream',
				'cache-control': 'no-store',
			});
			res.end(body);
		} catch {
			res.writeHead(404).end();
		}
	});
	await new Promise((ok, no) => {
		server.once('error', no);
		server.listen(0, host, ok);
	});
	return { server, origin: `http://${host}:${server.address().port}` };
}

async function launchBrowser(executable, profileDir, host) {
	const proc = spawn(executable, [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--disable-field-trial-config',
		'--no-first-run',
		'--no-default-browser-check',
		'--remote-debugging-port=0',
		`--remote-debugging-address=${host}`,
		`--user-data-dir=${profileDir}`,
		'about:blank',
	], { stdio: ['ignore', 'pipe', 'pipe'] });
	const wsUrl = await new Promise((ok, no) => {
		let stderr = '';
		const timer = setTimeout(() => no(new Error('Chromium startup timeout\n' + stderr)), 25000);
		proc.stderr.on('data', chunk => {
			stderr += chunk;
			const m = /DevTools listening on (ws:\S+)/.exec(stderr);
			if (m) {
				clearTimeout(timer);
				ok(m[1]);
			}
		});
		proc.once('exit', code => {
			clearTimeout(timer);
			no(new Error(`Chromium exited ${code}\n${stderr}`));
		});
	});
	const httpBase = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
	const ws = new WebSocket(wsUrl);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
	let nextId = 0;
	const pending = new Map();
	ws.onmessage = e => {
		const msg = JSON.parse(e.data);
		if (msg.id && pending.has(msg.id)) {
			const fn = pending.get(msg.id);
			pending.delete(msg.id);
			fn(msg);
		}
	};
	ws.onclose = () => {
		for (const [id, fn] of pending) { pending.delete(id); fn({ error: { message: 'closed' } }); }
	};
	const send = (method, params = {}) => new Promise((ok, no) => {
		const id = ++nextId;
		pending.set(id, msg => msg.error ? no(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result));
		ws.send(JSON.stringify({ id, method, params }));
	});
	return { proc, ws, httpBase, send };
}

class EditorPage {
	constructor(ws, mode) {
		this.ws = ws;
		this.mode = mode;
		this.id = 0;
		this.pending = new Map();
		this.listeners = [];
		ws.onmessage = e => {
			const m = JSON.parse(e.data);
			if (m.id && this.pending.has(m.id)) {
				const fn = this.pending.get(m.id);
				this.pending.delete(m.id);
				fn(m);
				return;
			}
			for (const l of [...this.listeners]) l(m);
		};
		ws.onclose = () => {
			for (const [id, fn] of this.pending) { this.pending.delete(id); fn({ error: { message: 'closed' } }); }
		};
	}
	send(method, params = {}) {
		return new Promise((ok, no) => {
			const id = ++this.id;
			this.pending.set(id, m => m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result));
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}
	once(method, timeout = 20000) {
		return new Promise((ok, no) => {
			const timer = setTimeout(() => {
				const idx = this.listeners.indexOf(l);
				if (idx >= 0) this.listeners.splice(idx, 1);
				no(new Error(`timeout waiting for ${method}`));
			}, timeout);
			const l = m => {
				if (m.method === method) {
					clearTimeout(timer);
					const idx = this.listeners.indexOf(l);
					if (idx >= 0) this.listeners.splice(idx, 1);
					ok(m.params);
				}
			};
			this.listeners.push(l);
		});
	}
	async init() {
		await this.send('Page.enable');
		await this.send('Runtime.enable');
		await this.send('DOM.enable');
		try {
			const { windowId, bounds } = await this.send('Browser.getWindowForTarget');
			if (bounds.width < 1400 || bounds.height < 1100) {
				await this.send('Browser.setWindowBounds', { windowId, bounds: { width: 1400, height: 1100 } });
			}
		} catch {}
		const { product } = await this.send('Browser.getVersion');
		const major = /\/(\d+)\./.exec(String(product || ''))?.[1] || '140';
		if (this.mode === 'phone') {
			await this.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
			await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
			await this.send('Emulation.setEmulatedMedia', {
				features: [
					{ name: 'pointer', value: 'coarse' },
					{ name: 'any-pointer', value: 'coarse' },
					{ name: 'hover', value: 'none' },
					{ name: 'any-hover', value: 'none' },
				],
			});
			await this.send('Emulation.setUserAgentOverride', {
				userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0 Mobile Safari/537.36`,
			});
		} else {
			await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
			await this.send('Emulation.setTouchEmulationEnabled', { enabled: false });
			await this.send('Emulation.setEmulatedMedia', {
				features: [
					{ name: 'pointer', value: 'fine' },
					{ name: 'any-pointer', value: 'fine' },
					{ name: 'hover', value: 'hover' },
					{ name: 'any-hover', value: 'hover' },
				],
			});
			await this.send('Emulation.setUserAgentOverride', {
				userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
			});
		}
		await this.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `
				Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
				Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true });
				window.__rapierBlobs = [];
				const origCreateObjectURL = URL.createObjectURL.bind(URL);
				URL.createObjectURL = function(obj) {
					if (obj instanceof Blob) window.__rapierBlobs.push(obj);
					return origCreateObjectURL(obj);
				};
			`,
		});
	}
	async goto(url) {
		const loaded = this.once('Page.loadEventFired', 30000);
		await this.send('Page.navigate', { url });
		await loaded;
		const href = await this.eval('location.href');
		if (!String(href || '').startsWith('http://')) {
			throw new Error(`blocked navigation to ${url} (landed at ${href})`);
		}
		await this.eval('typeof _rapierRuntimeReady === "undefined" ? true : _rapierRuntimeReady');
		await this.eval('typeof RapierParts === "undefined" || globalThis.RapierAgentBrowser ? true : RapierParts.need("agent").then(() => true, () => true)');
		await this.eval('window.RapierAgentBrowser.ready');
	}
	async eval(expression) {
		const r = await this.send('Runtime.evaluate', {
			expression: `(async () => (${expression}))()`,
			awaitPromise: true,
			returnByValue: true,
		});
		if (r.exceptionDetails) {
			throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
		}
		return r.result.value;
	}
	evalFn(fn, ...args) {
		return this.eval(`(${fn.toString()})(...${JSON.stringify(args)})`);
	}
	async waitFor(expr, timeout = 12000, label = expr) {
		const end = Date.now() + timeout;
		while (Date.now() < end) {
			try {
				const v = await this.eval(expr);
				if (v) return v;
			} catch {}
			await sleep(25);
		}
		throw new Error(`waitFor timeout: ${label}`);
	}
	async settle() {
		await sleep(20);
		await this.evalFn(() => new Promise(done => {
			setTimeout(() => requestAnimationFrame(() => done(true)), 10);
		}));
		await this.evalFn(async () => {
			if (typeof _rapierAwaitPaste === 'function') await _rapierAwaitPaste();
		}).catch(() => {});
		await sleep(15);
	}
	async pointActivate(x, y) {
		if (this.mode === 'phone') {
			const pt = { x: Math.round(x), y: Math.round(y), radiusX: 8, radiusY: 8, force: 0.6, id: 0 };
			await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
			await sleep(25);
			await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		} else {
			await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
			await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
			await sleep(20);
			await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
		}
	}
	async clickSelector(selector) {
		await this.evalFn(s => {
			const el = document.querySelector(s);
			if (!el) return;
			const shell = el.closest('.settings-disclosure[data-open="false"]');
			if (shell) document.querySelector(`[aria-controls="${shell.id}"]`)?.click();
			el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}, selector);
		await sleep(20);
		const rect = await this.evalFn(s => {
			const el = document.querySelector(s);
			if (!el) return null;
			const b = el.getBoundingClientRect();
			return { cx: b.x + b.width / 2, cy: b.y + b.height / 2, w: b.width, h: b.height };
		}, selector);
		assert.ok(rect && rect.w > 0 && rect.h > 0, `Missing control ${selector}`);
		await this.pointActivate(rect.cx, rect.cy);
	}
	async key(key, { code = key, keyCode, text, modifiers = 0 } = {}) {
		const kc = keyCode ?? { Enter: 13, Escape: 27, Backspace: 8, Delete: 46, Tab: 9 }[key] ?? key.toUpperCase().charCodeAt(0);
		await this.send('Input.dispatchKeyEvent', {
			type: 'keyDown', key, code, windowsVirtualKeyCode: kc, modifiers,
			...(text ? { text, unmodifiedText: text } : {}),
		});
		await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, modifiers });
	}
	async chord(letter, modifiers = 2) {
		const code = letter === '/' ? 'Slash' : 'Key' + letter.toUpperCase();
		const kc = letter === '/' ? 191 : letter.toUpperCase().charCodeAt(0);
		await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, code, windowsVirtualKeyCode: kc, modifiers });
		await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, code, windowsVirtualKeyCode: kc, modifiers });
	}
	async type(text) {
		await this.send('Input.insertText', { text });
	}
	async readSource() {
		return this.eval('window.RapierAgentBrowser.snapshot().then(s => s.text)');
	}
}

async function openEditorSession() {
	const executable = findChrome();
	assert.ok(executable, 'Chromium binary is required');
	const tmpDir = await mkdtemp(join(tmpdir(), 'rapier-list-bullets-'));
	let host = '127.0.0.1';
	let srv = await startServer(host);
	let browser = await launchBrowser(executable, join(tmpDir, 'profile-1'), host);
	let probePage = null;
	try {
		probePage = await newPage(browser, srv.origin, 'phone');
	} catch {
		try { browser.ws.close(); browser.proc.kill('SIGKILL'); } catch {}
		srv.server.close();
		host = '127.0.0.2';
		srv = await startServer(host);
		browser = await launchBrowser(executable, join(tmpDir, 'profile-2'), host);
		probePage = await newPage(browser, srv.origin, 'phone');
	}
	await closePage(browser, probePage);
	return { tmpDir, server: srv.server, origin: srv.origin, browser };
}

async function newPage(browser, origin, mode) {
	const { browserContextId } = await browser.send('Target.createBrowserContext');
	try { await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId }); } catch {}
	const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
	const list = await (await fetch(browser.httpBase + '/json/list')).json();
	const target = list.find(t => t.id === targetId);
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
	const page = new EditorPage(ws, mode);
	page.targetId = targetId;
	page.browserContextId = browserContextId;
	await page.init();
	await page.send('Page.bringToFront');
	await page.goto(`${origin}/rapier.html`);
	return page;
}

async function closePage(browser, page) {
	if (!page) return;
	try {
		await browser.send('Target.closeTarget', { targetId: page.targetId });
		page.ws.close();
		await browser.send('Target.disposeBrowserContext', { browserContextId: page.browserContextId });
	} catch {}
}

async function ensureSettingsClosed(page) {
	const open = await page.eval(`document.getElementById('settings-overlay')?.classList.contains('open') === true`).catch(() => false);
	if (open) {
		await page.clickSelector('[data-action="settings-close"]');
		await page.settle();
	}
}

async function openDoc(page, tmpDir, name, content) {
	const filePath = join(tmpDir, name);
	await writeFile(filePath, content, 'utf8');
	await ensureSettingsClosed(page);
	await page.send('Page.bringToFront');
	await page.clickSelector('#btn-overflow');
	await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, 8000, 'settings open');
	await page.settle();
	await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
	const beforeDoc = await page.eval('window.RapierAgentBrowser.snapshot().then(s => s.documentId)');
	const [chooser] = await Promise.all([
		page.once('Page.fileChooserOpened', 10000),
		page.clickSelector('[data-action="open-document"]'),
	]);
	await page.send('DOM.setFileInputFiles', { files: [filePath], backendNodeId: chooser.backendNodeId });
	await page.waitFor(`(async () => {
		const q = document.getElementById('confirm-overlay');
		if (q && !q.inert && q.getAttribute('aria-hidden') !== 'true') return 'confirm';
		return (await window.RapierAgentBrowser.snapshot()).documentId !== ${JSON.stringify(beforeDoc)} ? 'opened' : false;
	})()`, 15000, 'file admitted');
	const confirmUp = await page.eval(`(() => { const q = document.getElementById('confirm-overlay'); return !!q && q.getAttribute('aria-hidden') !== 'true'; })()`);
	if (confirmUp) await page.clickSelector('[data-action="confirm-secondary"]');
	await page.waitFor(`(async () => window.RapierAgentBrowser?.status().ready === true && (await window.RapierAgentBrowser.snapshot()).documentId !== ${JSON.stringify(beforeDoc)})()`, 20000, 'doc settled');
	await page.settle();
	await page.evalFn(() => document.activeElement?.blur?.());
	await page.settle();
}

async function tapWords(page, needle) {
	const pt = await page.evalFn(needle => {
		const host = document.getElementById('editor-blocks');
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const idx = node.data.indexOf(needle);
			if (idx < 0 || !node.parentElement?.getClientRects().length) continue;
			node.parentElement.scrollIntoView({ block: 'center' });
			const range = document.createRange();
			range.setStart(node, idx);
			range.setEnd(node, Math.min(node.data.length, idx + Math.max(1, Math.min(3, needle.length))));
			const r = range.getBoundingClientRect();
			if (r.height > 0) return { cx: r.x + Math.max(2, r.width / 2), cy: r.y + r.height / 2 };
		}
		return null;
	}, needle);
	assert.ok(pt, `Rendered text not found: ${needle}`);
	await sleep(30);
	await page.pointActivate(pt.cx, pt.cy);
	await page.waitFor(`!!document.querySelector('.block-wrapper--editing .block-edit')`, 8000, `open ${needle}`);
	await page.settle();
}

async function placeCaret(page, needle, where = 'end') {
	const ok = await page.evalFn((needle, where) => {
		const edit = document.querySelector('.block-wrapper--editing .block-edit');
		if (!edit) return false;
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const idx = node.data.indexOf(needle);
			if (idx < 0) continue;
			const offset = where === 'end' ? idx + needle.length : where === 'start' ? idx : idx + Number(where);
			const r = document.createRange();
			r.setStart(node, offset);
			r.collapse(true);
			const sel = getSelection();
			sel.removeAllRanges();
			sel.addRange(r);
			return true;
		}
		return false;
	}, needle, where);
	assert.equal(ok, true, `Caret target missing: ${needle}`);
}

async function selectWords(page, needle) {
	const ok = await page.evalFn(needle => {
		const edit = document.querySelector('.block-wrapper--editing .block-edit');
		if (!edit) return false;
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const idx = node.data.indexOf(needle);
			if (idx < 0) continue;
			const r = document.createRange();
			r.setStart(node, idx);
			r.setEnd(node, idx + needle.length);
			const sel = getSelection();
			sel.removeAllRanges();
			sel.addRange(r);
			return true;
		}
		return false;
	}, needle);
	assert.equal(ok, true, `Selection target missing: ${needle}`);
}

function pasteInEdit(page, flavors) {
	return page.evalFn(flavors => {
		const edit = document.querySelector('.block-wrapper--editing .block-edit');
		const sel = getSelection();
		const target = (sel?.anchorNode?.nodeType === 1 ? sel.anchorNode : sel?.anchorNode?.parentElement) || edit;
		const dt = new DataTransfer();
		for (const [k, v] of Object.entries(flavors)) dt.setData(k, v);
		const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
		target.dispatchEvent(ev);
		return ev.defaultPrevented;
	}, flavors);
}

async function assertSourceSwitchAndSaveReopen(page, tmpDir, tag, expected) {
	assert.equal(await page.readSource(), expected);
	await page.chord('/', 2);
	await page.waitFor(`rapier.view.mode === 'source' && !rapier.sourceTransition.busy`, 10000, 'source view');
	await page.settle();
	assert.equal(await page.eval(`document.getElementById('source-textarea').value`), expected);
	await page.chord('/', 2);
	await page.waitFor(`rapier.view.mode !== 'source' && !rapier.sourceTransition.busy`, 10000, 'rendered view');
	await page.settle();
	assert.equal(await page.readSource(), expected);

	await page.evalFn(() => { window.__rapierBlobs.length = 0; });
	await ensureSettingsClosed(page);
	const dirty = await page.eval(`document.getElementById('filename-dirty')?.hidden === false`).catch(() => false);
	if (dirty) {
		await page.chord('s', 2);
		const asked = await page.waitFor(`(() => { const q = document.getElementById('confirm-overlay'); return !!q && !q.inert && q.getAttribute('aria-hidden') !== 'true'; })()`, 700, 'ask where').then(() => true, () => false);
		if (asked) await page.clickSelector('[data-action="confirm-secondary"]');
	} else {
		await page.evalFn(() => RapierAgentBrowser.invoke('export', { format: 'markdown', to: 'file' }, { actor: 'agent', principal: 'test', transport: 'webmcp' }));
	}
	await page.waitFor(`window.__rapierBlobs.length > 0`, 12000, 'saved blob');
	await page.settle();
	const saved = await page.evalFn(() => window.__rapierBlobs[window.__rapierBlobs.length - 1].text());
	assert.equal(saved, expected);
	await openDoc(page, tmpDir, `reopen-${tag}.md`, saved);
	assert.equal(await page.readSource(), expected);
}

test('list editing preserves every bullet item and marker across phone touch and desktop', async t => {
	const session = await openEditorSession();
	t.after(async () => {
		try { session.browser.ws.close(); } catch {}
		try { session.browser.proc.kill('SIGKILL'); } catch {}
		session.server.close();
		await rm(session.tmpDir, { recursive: true, force: true }).catch(() => {});
	});

	for (const mode of ['phone', 'desktop']) {
		const page = await newPage(session.browser, session.origin, mode);
		try {
			await t.test(`${mode}: empty bullet items stay tappable and keep their markers when closing, reopening, or editing neighbours`, async () => {
				const before = 'Lead para.\n\n- Milk\n- Eggs\n- Cheese\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-empty-mid.md`, before);
				await tapWords(page, 'Eggs');
				await selectWords(page, 'Eggs');
				await page.key('Backspace');
				await page.settle();
				await page.evalFn(() => document.activeElement?.blur?.());
				await sleep(420);
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n- Milk\n-\n- Cheese\n\nTrail para.\n');

				await tapWords(page, 'Milk');
				await placeCaret(page, 'Milk', 'end');
				await page.type(' carton');
				await page.settle();
				await page.evalFn(() => document.activeElement?.blur?.());
				await sleep(420);
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n- Milk carton\n-\n- Cheese\n\nTrail para.\n');

				const midPt = await page.evalFn(() => {
					const emptyLi = document.querySelectorAll('#editor-blocks .block-read li')[1];
					emptyLi.scrollIntoView({ block: 'center' });
					const r = emptyLi.getBoundingClientRect();
					return r.height > 0 ? { cx: r.left + Math.min(20, Math.max(4, r.width / 4)), cy: r.top + r.height / 2 } : null;
				});
				assert.ok(midPt, 'Empty middle bullet must have non-zero rendered line height');
				await page.pointActivate(midPt.cx, midPt.cy);
				await page.waitFor(`!!document.querySelector('.block-wrapper--editing .block-edit')`, 8000, 'reopened empty middle bullet');
				await page.settle();
				await page.type('Butter');
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-empty-mid`, 'Lead para.\n\n- Milk carton\n- Butter\n- Cheese\n\nTrail para.\n');

				const tailDoc = 'Lead para.\n\n* First\n* Second\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-empty-tail.md`, tailDoc);
				await tapWords(page, 'Second');
				await placeCaret(page, 'Second', 'end');
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.evalFn(() => document.activeElement?.blur?.());
				await sleep(420);
				await page.settle();
				const tailPt = await page.evalFn(() => {
					const emptyLi = document.querySelectorAll('#editor-blocks .block-read li')[2];
					emptyLi.scrollIntoView({ block: 'center' });
					const r = emptyLi.getBoundingClientRect();
					return r.height > 0 ? { cx: r.left + Math.min(20, Math.max(4, r.width / 4)), cy: r.top + r.height / 2 } : null;
				});
				assert.ok(tailPt, 'Empty trailing bullet must have non-zero rendered line height');
				await page.pointActivate(tailPt.cx, tailPt.cy);
				await page.waitFor(`!!document.querySelector('.block-wrapper--editing .block-edit')`, 8000, 'reopened empty trailing bullet');
				await page.settle();
				await page.type('Third');
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-empty-tail`, 'Lead para.\n\n* First\n* Second\n* Third\n\nTrail para.\n');
			});

			await t.test(`${mode}: pasting plain, multiline, or rich text into a settled empty bullet or numbered item keeps its marker`, async () => {
				for (const [tag, initial, flavors, expectedBody] of [
					['dash-plain', '- Onlyitem', { 'text/plain': 'Buy milk' }, '- Buy milk'],
					['dash-multi', '- Onlyitem', { 'text/plain': 'Buy milk\nBuy eggs' }, '- Buy milk\n- Buy eggs'],
					['plus-rich', '+ Onlyitem', { 'text/html': '<strong>Rich</strong> milk', 'text/plain': 'Rich milk' }, '+ **Rich** milk'],
					['num-plain', '1. Onlyitem', { 'text/plain': 'First step' }, '1. First step'],
				]) {
					const doc = `Lead para.\n\n${initial}\n\nTrail para.\n`;
					await openDoc(page, session.tmpDir, `${mode}-settled-${tag}.md`, doc);
					await tapWords(page, 'Onlyitem');
					await selectWords(page, 'Onlyitem');
					await page.key('Backspace');
					await sleep(600);
					await page.settle();
					await pasteInEdit(page, flavors);
					await page.settle();
					await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-settled-${tag}`, `Lead para.\n\n${expectedBody}\n\nTrail para.\n`);
				}
			});

			await t.test(`${mode}: cross-item paste, cross-item IME composition, and leading-space paste inside a list preserve markers and clean source`, async () => {
				const crossPasteDoc = 'Lead para.\n\n+ Alpha one\n+ Beta two\n+ Gamma three\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-cross-paste.md`, crossPasteDoc);
				await tapWords(page, 'Alpha one');
				await page.evalFn(() => {
					const lis = document.querySelectorAll('.block-wrapper--editing .block-edit li');
					getSelection().setBaseAndExtent(lis[0].firstChild, 0, lis[1].firstChild, 4);
				});
				await pasteInEdit(page, { 'text/plain': 'Joined' });
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-cross-paste`, 'Lead para.\n\n+ Joined two\n+ Gamma three\n\nTrail para.\n');

				const crossImeDoc = 'Lead para.\n\n* Alpha one\n* Beta two\n* Gamma three\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-cross-ime.md`, crossImeDoc);
				await tapWords(page, 'Alpha one');
				await page.evalFn(() => {
					const lis = document.querySelectorAll('.block-wrapper--editing .block-edit li');
					getSelection().setBaseAndExtent(lis[0].firstChild, 0, lis[1].firstChild, 4);
				});
				await page.send('Input.imeSetComposition', { text: 'Merged', selectionStart: 6, selectionEnd: 6 });
				await page.send('Input.insertText', { text: 'Merged' });
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-cross-ime`, 'Lead para.\n\n* Merged two\n* Gamma three\n\nTrail para.\n');

				const looseDoc = 'Lead para.\n\n+ Looseone the\n\n+ Loosetwo beta\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-lead-space.md`, looseDoc);
				await tapWords(page, 'Looseone the');
				await placeCaret(page, 'Looseone the', 'end');
				await pasteInEdit(page, { 'text/plain': ' pasted' });
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-lead-space`, 'Lead para.\n\n+ Looseone the pasted\n\n+ Loosetwo beta\n\nTrail para.\n');
			});

			await t.test(`${mode}: indenting and outdenting nested list items via Backspace, Enter, and Tab preserve *, +, and ) markers`, async () => {
				const nestedMixed = 'Lead para.\n\n* Outerone\n  + Innerone\n  + Innertwo\n* Outertwo\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-outdent-bs.md`, nestedMixed);
				await tapWords(page, 'Innerone');
				await placeCaret(page, 'Innerone', 'start');
				await page.key('Backspace');
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n* Outerone\n* Innerone\n  + Innertwo\n* Outertwo\n\nTrail para.\n');
				await page.chord('z', 2);
				await page.settle();
				assert.equal(await page.readSource(), nestedMixed);
				await page.chord('y', 2);
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n* Outerone\n* Innerone\n  + Innertwo\n* Outertwo\n\nTrail para.\n');

				await openDoc(page, session.tmpDir, `${mode}-outdent-enter.md`, nestedMixed);
				await tapWords(page, 'Innerone');
				await placeCaret(page, 'Innerone', 'end');
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.type('Promoted');
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n* Outerone\n  + Innerone\n* Promoted\n  + Innertwo\n* Outertwo\n\nTrail para.\n');

				const nestedParen = 'Lead para.\n\n1) Outerone\n   1) Innerone\n   2) Innertwo\n2) Outertwo\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-outdent-paren.md`, nestedParen);
				await tapWords(page, 'Innerone');
				await placeCaret(page, 'Innerone', 'start');
				await page.key('Backspace');
				await page.settle();
				assert.equal(await page.readSource(), 'Lead para.\n\n1) Outerone\n2) Innerone\n   1) Innertwo\n3) Outertwo\n\nTrail para.\n');

				const starFlat = 'Lead para.\n\n* First star\n* Second star\n* Third star\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-indent-star.md`, starFlat);
				await tapWords(page, 'Second star');
				await placeCaret(page, 'Second star', 'start');
				await page.key('Tab');
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-indent-star`, 'Lead para.\n\n* First star\n  * Second star\n* Third star\n\nTrail para.\n');
			});

			await t.test(`${mode}: Enter at end of parent item with nested list followed by Backspace or second Enter preserves all items and markers`, async () => {
				const nestedMixed = 'Lead para.\n\n* Outerone\n  + Innerone\n  + Innertwo\n* Outertwo\n\nTrail para.\n';
				await openDoc(page, session.tmpDir, `${mode}-parent-enter-bs.md`, nestedMixed);
				await tapWords(page, 'Outerone');
				await placeCaret(page, 'Outerone', 'end');
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.key('Backspace');
				await page.settle();
				assert.equal(await page.readSource(), nestedMixed);

				await openDoc(page, session.tmpDir, `${mode}-parent-enter-twice.md`, nestedMixed);
				await tapWords(page, 'Outerone');
				await placeCaret(page, 'Outerone', 'end');
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.key('Enter', { text: '\r' });
				await page.settle();
				await page.type('Betweenpara');
				await page.settle();
				const afterTwice = await page.readSource();
				assert.equal(afterTwice, 'Lead para.\n\n* Outerone\n\nBetweenpara\n\n+ Innerone\n+ Innertwo\n\n* Outertwo\n\nTrail para.\n');
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-parent-enter-twice`, afterTwice);
			});

			await t.test(`${mode}: combined document with -, *, +, nested, task, numbered, quoted, and tight-after-paragraph lists survives autocorrect, dictation, Undo/Redo, view switch, and Save/Reopen`, async () => {
				const combined = [
					'Intro paragraph.',
					'- Tight dash one',
					'- Tight dash two',
					'',
					'* Star typoword item',
					'* Star second item',
					'',
					'+ Plus first item',
					'+ Plus second item',
					'',
					'- [ ] Task open item',
					'- [x] Task done item',
					'',
					'1. Numbered one',
					'2. Numbered two',
					'',
					'> - Quoted one',
					'> - Quoted two',
					'',
				].join('\n');
				await openDoc(page, session.tmpDir, `${mode}-combined.md`, combined);

				await tapWords(page, 'Star typoword item');
				await page.evalFn(() => {
					const edit = document.querySelector('.block-wrapper--editing .block-edit');
					const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
					let node;
					while ((node = walker.nextNode())) {
						const at = node.data.indexOf('typoword');
						if (at >= 0) {
							getSelection().collapse(node, at + 8);
							const sr = new StaticRange({ startContainer: node, startOffset: at, endContainer: node, endOffset: at + 8 });
							const dt = new DataTransfer();
							dt.setData('text/plain', 'corrected');
							const ev = new InputEvent('beforeinput', { inputType: 'insertReplacementText', data: null, dataTransfer: dt, bubbles: true, cancelable: true, composed: true });
							Object.defineProperty(ev, 'getTargetRanges', { value: () => [sr], configurable: true });
							const host = document.getElementById('editor-blocks');
							const beforeHTML = edit.innerHTML;
							if (host.dispatchEvent(ev) && edit.innerHTML === beforeHTML) {
								node.replaceData(at, 8, 'corrected');
								getSelection().collapse(node, at + 9);
								host.dispatchEvent(new InputEvent('input', { inputType: 'insertReplacementText', data: null, dataTransfer: dt, bubbles: true, composed: true }));
							}
							break;
						}
					}
				});
				await page.settle();

				await tapWords(page, 'Quoted two');
				await placeCaret(page, 'Quoted two', 'end');
				for (const chunk of [' dictated', ' dictated phrase']) {
					await page.send('Input.imeSetComposition', { text: chunk, selectionStart: chunk.length, selectionEnd: chunk.length });
				}
				await page.send('Input.insertText', { text: ' dictated phrase' });
				await page.settle();

				const expected = combined
					.replace('* Star typoword item', '* Star corrected item')
					.replace('> - Quoted two', '> - Quoted two dictated phrase');
				assert.equal(await page.readSource(), expected);

				await page.chord('z', 2);
				await page.settle();
				assert.equal(await page.readSource(), combined.replace('* Star typoword item', '* Star corrected item'));
				await page.chord('y', 2);
				await page.settle();
				await assertSourceSwitchAndSaveReopen(page, session.tmpDir, `${mode}-combined`, expected);
			});
		} finally {
			await closePage(session.browser, page);
		}
	}
});