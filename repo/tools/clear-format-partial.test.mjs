import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.RAPIER_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..'));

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
	for (const envKey of ['RAPIER_CHROME', 'CHROME_BIN']) {
		if (process.env[envKey] && existsSync(process.env[envKey])) return process.env[envKey];
	}
	const pw = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
	if (existsSync(pw)) {
		const dirs = readdirSync(pw).sort().reverse();
		for (const d of dirs) {
			if ((d.startsWith('chrome-for-testing-') || d.startsWith('chromium-')) && !d.includes('headless')) {
				for (const p of [join(pw, d, 'chrome-linux64', 'chrome'), join(pw, d, 'chrome-linux', 'chrome')]) {
					if (existsSync(p)) return p;
				}
			}
		}
	}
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
	const fallbackRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, `http://${host}`);
			const rel = decodeURIComponent(url.pathname === '/' ? '/rapier.html' : url.pathname);
			let filePath = resolve(ROOT, '.' + rel);
			if (!filePath.startsWith(ROOT)) {
				res.writeHead(403).end();
				return;
			}
			let info = await stat(filePath).catch(() => null);
			if ((!info || !info.isFile()) && ROOT !== fallbackRoot) {
				const alt = resolve(fallbackRoot, '.' + rel);
				if (alt.startsWith(fallbackRoot)) {
					filePath = alt;
					info = await stat(filePath).catch(() => null);
				}
			}
			if (!info || !info.isFile()) {
				res.writeHead(404).end();
				return;
			}
			const body = await readFile(filePath);
			res.writeHead(200, {
				'content-type': MIME[extname(filePath)] || 'application/octet-stream',
				'cache-control': 'no-store',
				'connection': 'close',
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
	constructor(ws) {
		this.ws = ws;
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
		await this.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `
				Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
				Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true });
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
		await this.waitFor('typeof rapier !== "undefined" && typeof _rapierSourceText === "function" && !!document.querySelector("#editor-blocks .block-wrapper")', 15000, 'editor booted');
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
		await sleep(15);
	}
	async mouseClick(x, y) {
		await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
		await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
		await sleep(20);
		await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
	}
	async clickSelector(selector) {
		const hidden = await this.evalFn(s => {
			const el = document.querySelector(s);
			return !el || !el.getClientRects().length || !el.offsetParent;
		}, selector);
		if (hidden && await pageHasExpandedChild(this, selector)) {
			await this.clickSelector('#fmt-btn-expand');
			await this.settle();
		}
		await this.evalFn(s => {
			const el = document.querySelector(s);
			if (!el) return;
			const shell = el.closest('.settings-disclosure[data-open="false"]');
			if (shell) document.querySelector(`[aria-controls="${shell.id}"]`)?.click();
			el.scrollIntoView({ block: 'nearest', inline: 'center' });
		}, selector);
		await sleep(20);
		const rect = await this.evalFn(s => {
			const el = document.querySelector(s);
			if (!el) return null;
			const b = el.getBoundingClientRect();
			return { cx: b.x + b.width / 2, cy: b.y + b.height / 2, w: b.width, h: b.height };
		}, selector);
		assert.ok(rect && rect.w > 0 && rect.h > 0, `Missing control ${selector}`);
		await this.mouseClick(rect.cx, rect.cy);
	}
	async typeSpace() {
		await this.send('Input.dispatchKeyEvent', {
			type: 'keyDown',
			key: ' ',
			code: 'Space',
			windowsVirtualKeyCode: 32,
			text: ' ',
			unmodifiedText: ' ',
		});
		await this.send('Input.dispatchKeyEvent', {
			type: 'keyUp',
			key: ' ',
			code: 'Space',
			windowsVirtualKeyCode: 32,
		});
	}
	async readSource() {
		return this.eval('_rapierSourceText()');
	}
}

function pageHasExpandedChild(page, selector) {
	return page.evalFn(s => !!document.querySelector(s)?.closest('#format-toolbar-expanded'), selector);
}

async function newPage(browser, origin) {
	const { browserContextId } = await browser.send('Target.createBrowserContext');
	try { await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId }); } catch {}
	const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
	const list = await (await fetch(browser.httpBase + '/json/list')).json();
	const target = list.find(t => t.id === targetId);
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
	const page = new EditorPage(ws);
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

async function openEditorSession() {
	const executable = findChrome();
	assert.ok(executable, 'Chromium binary is required');
	const tmpDir = await mkdtemp(join(tmpdir(), 'rapier-clear-format-'));
	let host = '127.0.0.1';
	let srv = await startServer(host);
	let browser = await launchBrowser(executable, join(tmpDir, 'profile-1'), host);
	let page = null;
	try {
		page = await newPage(browser, srv.origin);
	} catch {
		try { browser.ws.close(); browser.proc.kill('SIGKILL'); } catch {}
		try { srv.server.closeAllConnections?.(); srv.server.close(); } catch {}
		host = '127.0.0.2';
		srv = await startServer(host);
		browser = await launchBrowser(executable, join(tmpDir, 'profile-2'), host);
		try {
			page = await newPage(browser, srv.origin);
		} catch (err) {
			try { browser.ws.close(); browser.proc.kill('SIGKILL'); } catch {}
			try { srv.server.closeAllConnections?.(); srv.server.close(); } catch {}
			await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
			throw err;
		}
	}
	return { tmpDir, server: srv.server, origin: srv.origin, browser, page };
}

async function closeEditorSession(session) {
	if (!session) return;
	await closePage(session.browser, session.page);
	try { session.browser.ws.close(); } catch {}
	try { session.browser.proc.kill('SIGKILL'); } catch {}
	try { session.server.closeAllConnections?.(); session.server.close(); } catch {}
	await rm(session.tmpDir, { recursive: true, force: true }).catch(() => {});
}

async function loadMarkdown(page, content) {
	await leaveEdit(page);
	await page.evalFn(() => document.querySelectorAll('#toast-root > *').forEach(toast => toast.remove()));
	const token = 'cfp_' + Math.random().toString(36).slice(2) + '.md';
	await page.evalFn((text, name) => {
		rapier.revision.savedGeneration = rapier.revision.generation;
		const dt = new DataTransfer();
		dt.items.add(new File([text], name, { type: 'text/markdown' }));
		const input = document.getElementById('file-input');
		input.files = dt.files;
		input.dispatchEvent(new Event('change'));
	}, content, token);
	await page.waitFor(`rapier.document.filename === ${JSON.stringify(token)} && _rapierSourceText() === ${JSON.stringify(content)}`, 10000, 'markdown loaded');
	await page.settle();
	await leaveEdit(page);
}

async function leaveEdit(page) {
	const editing = `!!document.querySelector('#editor-blocks .block-wrapper--editing')`;
	for (let attempt = 0; attempt < 4; attempt++) {
		if (!(await page.eval(editing))) return;
		await page.evalFn(() => {
			const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
			if (edit && !edit.contains(document.activeElement)) edit.focus({ preventScroll: true });
			getSelection().removeAllRanges();
			document.activeElement?.blur?.();
		});
		await page.settle();
		try {
			await page.waitFor(`!${editing}`, 3000, 'left edit');
			return;
		} catch {}
	}
}

async function tapWords(page, needle) {
	await page.evalFn(() => document.querySelectorAll('#toast-root > *').forEach(toast => toast.remove()));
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
	for (let attempt = 0; attempt < 3; attempt++) {
		await sleep(60);
		await page.mouseClick(pt.cx, pt.cy);
		try {
			await page.waitFor(`!!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')`, 5000, `open ${needle}`);
			await page.settle();
			await sleep(80);
			if (await page.eval(`!!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')`)) return;
		} catch {
			if (attempt === 2) throw new Error(`Could not open block containing ${needle}`);
		}
	}
}

async function selectSubstringInEdit(page, needle) {
	const ok = await page.evalFn(needle => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		if (!edit) return false;
		const nodes = [];
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
		let full = '';
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			nodes.push({ node, start: full.length, end: full.length + node.data.length });
			full += node.data;
		}
		const from = full.indexOf(needle);
		if (from < 0) return false;
		const to = from + needle.length;
		const startHit = nodes.find(entry => from >= entry.start && from <= entry.end);
		const endHit = nodes.find(entry => to >= entry.start && to <= entry.end);
		if (!startHit || !endHit) return false;
		edit.focus({ preventScroll: true });
		getSelection().setBaseAndExtent(startHit.node, from - startHit.start, endHit.node, to - endHit.start);
		document.dispatchEvent(new Event('selectionchange'));
		return true;
	}, needle);
	assert.equal(ok, true, `Selection target missing: ${needle}`);
	await page.settle();
	await page.waitFor(`document.getElementById('format-toolbar')?.getAttribute('aria-hidden') === 'false'`, 8000, 'format toolbar visible');
}

async function placeCaretAtEndOfEdit(page) {
	const ok = await page.evalFn(() => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		if (!edit) return false;
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
		let last = null;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node;
		if (!last) return false;
		edit.focus({ preventScroll: true });
		getSelection().setBaseAndExtent(last, last.data.length, last, last.data.length);
		document.dispatchEvent(new Event('selectionchange'));
		return true;
	});
	assert.equal(ok, true, 'Could not place caret at end of edit');
	await page.settle();
}

async function selectEntireEditWithTrailingSpace(page) {
	const selected = await page.evalFn(() => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		if (!edit) return null;
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
		let first = null, last = null;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (!first) first = node;
			last = node;
		}
		if (!first || !last) return null;
		edit.focus({ preventScroll: true });
		getSelection().setBaseAndExtent(first, 0, last, last.data.length);
		document.dispatchEvent(new Event('selectionchange'));
		return getSelection().toString();
	});
	assert.ok(selected && /\s$/.test(selected), `Expected trailing whitespace in selection, got ${JSON.stringify(selected)}`);
	await page.settle();
	await page.waitFor(`document.getElementById('format-toolbar')?.getAttribute('aria-hidden') === 'false'`, 8000, 'format toolbar visible');
}

async function pressClearFormatting(page) {
	await page.clickSelector('#format-toolbar [data-cmd="clear"]');
	await page.settle();
}

async function readRenderedMarks(page, selector) {
	return page.evalFn(sel => {
		const read = document.querySelector('#editor-blocks .block-read');
		if (!read) return [];
		return [...read.querySelectorAll(sel)].map(el => el.textContent);
	}, selector);
}

test('clear formatting on partial inline runs and trailing-space headings and quotes', async t => {
	const session = await openEditorSession();
	t.after(() => closeEditorSession(session));
	const { page } = session;

	await t.test('middle of a highlighted phrase clears only the selected middle', async () => {
		await loadMarkdown(page, '==alpha beta gamma==\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '==alpha== beta ==gamma==\n');
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['alpha', 'gamma']);
	});

	await t.test('colored highlight middle and highlight shoulders clear cleanly', async () => {
		await loadMarkdown(page, '<mark style="background-color:#35c57a">alpha beta gamma</mark>\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(
			await page.readSource(),
			'<mark style="background-color:#35c57a">alpha</mark> beta <mark style="background-color:#35c57a">gamma</mark>\n'
		);
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['alpha', 'gamma']);

		await loadMarkdown(page, '==alpha beta==\n');
		await tapWords(page, 'alpha');
		await selectSubstringInEdit(page, 'alpha');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), 'alpha ==beta==\n');
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['beta']);

		await loadMarkdown(page, '==alpha beta==\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '==alpha== beta\n');
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['alpha']);
	});

	await t.test('middle of bold, italic, code, and color phrases clears only the selected middle', async () => {
		await loadMarkdown(page, '**alpha beta gamma**\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '**alpha** beta **gamma**\n');
		assert.deepEqual(await readRenderedMarks(page, 'strong'), ['alpha', 'gamma']);

		await loadMarkdown(page, '*alpha beta gamma*\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '*alpha* beta *gamma*\n');
		assert.deepEqual(await readRenderedMarks(page, 'em'), ['alpha', 'gamma']);

		await loadMarkdown(page, '`alpha beta gamma`\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '`alpha` beta `gamma`\n');
		assert.deepEqual(await readRenderedMarks(page, 'code'), ['alpha', 'gamma']);

		await loadMarkdown(page, '<span style="color:#b32034">alpha beta gamma</span>\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '<span style="color:#b32034">alpha </span>beta<span style="color:#b32034"> gamma</span>\n');
		assert.deepEqual(await readRenderedMarks(page, 'span[style*="color"]'), ['alpha ', ' gamma']);
	});

	await t.test('combined highlight and bold phrase clears only the selected middle', async () => {
		await loadMarkdown(page, '==**alpha beta gamma**==\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '==**alpha**== beta ==**gamma**==\n');
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['alpha', 'gamma']);
		assert.deepEqual(await readRenderedMarks(page, 'strong'), ['alpha', 'gamma']);

		await loadMarkdown(page, '**==alpha beta gamma==**\n');
		await tapWords(page, 'beta');
		await selectSubstringInEdit(page, 'beta');
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), '**==alpha==** beta **==gamma==**\n');
		assert.deepEqual(await readRenderedMarks(page, 'mark'), ['alpha', 'gamma']);
		assert.deepEqual(await readRenderedMarks(page, 'strong'), ['alpha', 'gamma']);
	});

	await t.test('heading selected with its trailing space becomes a plain paragraph', async () => {
		await loadMarkdown(page, '## Heading title \n');
		await tapWords(page, 'Heading');
		await selectEntireEditWithTrailingSpace(page);
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), 'Heading title\n');
		assert.equal(await page.eval(`!!document.querySelector('#editor-blocks .block-read h2')`), false);
		assert.equal(await page.eval(`document.querySelector('#editor-blocks .block-read p')?.textContent?.trim()`), 'Heading title');

		await loadMarkdown(page, '## **Heading title**\n');
		await tapWords(page, 'Heading');
		await placeCaretAtEndOfEdit(page);
		await page.typeSpace();
		await page.settle();
		await selectEntireEditWithTrailingSpace(page);
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), 'Heading title\n');
		assert.equal(await page.eval(`!!document.querySelector('#editor-blocks .block-read h2')`), false);
		assert.deepEqual(await readRenderedMarks(page, 'strong'), []);
	});

	await t.test('quote selected with its trailing space becomes a plain paragraph', async () => {
		await loadMarkdown(page, '> Quoted line \n');
		await tapWords(page, 'Quoted');
		await selectEntireEditWithTrailingSpace(page);
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), 'Quoted line\n');
		assert.equal(await page.eval(`!!document.querySelector('#editor-blocks .block-read blockquote')`), false);
		assert.equal(await page.eval(`document.querySelector('#editor-blocks .block-read p')?.textContent?.trim()`), 'Quoted line');

		await loadMarkdown(page, '> ==Quoted line==\n');
		await tapWords(page, 'Quoted');
		await placeCaretAtEndOfEdit(page);
		await page.typeSpace();
		await page.settle();
		await selectEntireEditWithTrailingSpace(page);
		await pressClearFormatting(page);
		await leaveEdit(page);
		assert.equal(await page.readSource(), 'Quoted line\n');
		assert.equal(await page.eval(`!!document.querySelector('#editor-blocks .block-read blockquote')`), false);
		assert.deepEqual(await readRenderedMarks(page, 'mark'), []);
	});
});
