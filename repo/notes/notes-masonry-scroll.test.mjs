import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {admitIdentities, emptyIndex, reconcile, serializeIndex} from './model.mjs';

const NOTES_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(NOTES_DIR, '..');
const SITE = ['https:', '', 'rapier.website'].join('/');
const CHROMIUM_BIN = process.env.RAPIER_CHROME || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : '/usr/bin/google-chrome');
const DEVTOOLS_RE = new RegExp('DevTools listening on (ws:' + '/' + '/[^\\s]+)');

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.webmanifest': 'application/manifest+json',
	'.ico': 'image/x-icon',
};

const TINTS = ['', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown'];

function ensureFreshBundle() {
	const indexHtml = path.join(REPO_DIR, 'index.html');
	const partsDir = path.join(REPO_DIR, 'parts');
	const notesMtime = fs.statSync(path.join(REPO_DIR, 'notes/notes.js')).mtimeMs;
	const cssMtime = fs.statSync(path.join(REPO_DIR, 'editor/styles/rapier-notes.css')).mtimeMs;
	const latestSource = Math.max(notesMtime, cssMtime);
	const builtMtime = fs.existsSync(indexHtml) && fs.existsSync(partsDir) ? fs.statSync(indexHtml).mtimeMs : 0;
	if (builtMtime >= latestSource) return;
	const rapierHtmlPath = path.join(REPO_DIR, 'rapier.html');
	const swPath = path.join(REPO_DIR, 'sw.js');
	const prevRapier = fs.existsSync(rapierHtmlPath) ? fs.readFileSync(rapierHtmlPath) : null;
	const prevSw = fs.existsSync(swPath) ? fs.readFileSync(swPath) : null;
	const lockDir = path.join(os.homedir(), 'rapier-shared');
	const env = {...process.env, RAPIER_PACK: 'fast', NODE_OPTIONS: '--max-old-space-size=1536'};
	try {
		const res = fs.existsSync(lockDir)
			? spawnSync('flock', [path.join(lockDir, 'build.lock'), process.execPath, 'tools/build.mjs'], {cwd: REPO_DIR, env, stdio: 'inherit'})
			: spawnSync(process.execPath, ['tools/build.mjs'], {cwd: REPO_DIR, env, stdio: 'inherit'});
		if (res.status !== 0) throw new Error('tools/build.mjs failed with status ' + res.status);
	} finally {
		if (prevRapier) fs.writeFileSync(rapierHtmlPath, prevRapier);
		if (prevSw) fs.writeFileSync(swPath, prevSw);
	}
}

function buildCorpus(count) {
	const entries = [];
	const names = [];
	for (let i = 0; i < count; i++) {
		const name = 'note-' + String(i).padStart(5, '0') + '.md';
		names.push(name);
		const paraCount = 1 + (i % 11);
		const lines = [];
		if (i % 4 === 0) {
			lines.push('---', 'tags:', '  - topic-' + (i % 19), '  - batch-' + (i % 7), '---', '');
		}
		lines.push('# Note ' + i + ' Harbor Ledger', '');
		if (i % 3 === 0) {
			lines.push('- [ ] Check mooring line ' + i, '- [x] Log barometer reading', '');
		}
		for (let p = 0; p < paraCount; p++) {
			const linkPart = (p === 0 && i % 5 === 0) ? ' See [[note-' + String((i + 17) % count).padStart(5, '0') + ']].' : '';
			lines.push('Paragraph ' + (p + 1) + ' of note ' + i + ': steady lantern bearing across the channel with clear soundings and dry stores.' + linkPart, '');
		}
		entries.push([name, lines.join('\n')]);
	}
	const index = reconcile(emptyIndex(), names).index;
	index.folderDeviceId = 'masonrywitness';
	admitIdentities(index, 'masonrywitness');
	for (let i = 0; i < count; i++) {
		const name = names[i];
		const meta = index.notes[name];
		meta.created = 1700000000000 + i;
		meta.modified = 1700000000000 + i;
		if (i < 4) meta.pinned = true;
		const tint = TINTS[i % TINTS.length];
		if (tint) meta.colour = tint;
	}
	entries.push(['notes.json', serializeIndex(index)]);
	return entries;
}

const assetCache = new Map();
async function readCachedBase64(fullPath) {
	let cached = assetCache.get(fullPath);
	if (!cached) {
		const bytes = await fsp.readFile(fullPath);
		cached = bytes.toString('base64');
		assetCache.set(fullPath, cached);
	}
	return cached;
}

async function launchBrowser(userDataDir) {
	const entryHtml = fs.existsSync(path.join(REPO_DIR, 'index.html')) ? '/index.html' : '/rapier.html';
	const proc = spawn(CHROMIUM_BIN, [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--single-process',
		'--disable-background-networking',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--window-size=390,844',
		'--remote-debugging-port=0',
		'--user-data-dir=' + userDataDir,
		'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe']});

	const wsUrl = await new Promise((resolveWs, rejectWs) => {
		let stderr = '';
		const timer = setTimeout(() => rejectWs(new Error('Timed out waiting for DevTools:\n' + stderr)), 30000);
		proc.stderr.on('data', chunk => {
			stderr += chunk.toString('utf8');
			const m = DEVTOOLS_RE.exec(stderr);
			if (m) {
				clearTimeout(timer);
				resolveWs(m[1]);
			}
		});
		proc.once('exit', (code, sig) => {
			clearTimeout(timer);
			rejectWs(new Error('Chromium exited (' + code + ', ' + sig + '):\n' + stderr));
		});
	});

	const ws = new WebSocket(wsUrl);
	await new Promise((res, rej) => {
		ws.addEventListener('open', res, {once: true});
		ws.addEventListener('error', rej, {once: true});
	});

	let nextId = 0;
	let closedReason = null;
	const pending = new Map();
	const listeners = new Map();
	const pageErrors = [];
	const keepAlive = setInterval(() => {}, 5000);

	function failPending(reason) {
		if (!closedReason) closedReason = reason;
		for (const [, p] of pending) p.rej(new Error(reason));
		pending.clear();
	}

	ws.addEventListener('close', ev => {
		failPending('DevTools WebSocket closed (' + ev.code + ')');
	});
	ws.addEventListener('error', () => {
		failPending('DevTools WebSocket error');
	});
	proc.once('exit', (code, sig) => {
		failPending('Chromium process exited (' + code + ', ' + sig + ')');
	});

	ws.addEventListener('message', event => {
		const msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
		if (msg.id && pending.has(msg.id)) {
			const {res, rej} = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
			else res(msg.result);
			return;
		}
		if (msg.method) {
			for (const fn of listeners.get(msg.method) || []) void fn(msg.params, msg.sessionId);
		}
	});

	const send = (method, params = {}, sessionId = undefined) => new Promise((res, rej) => {
		if (closedReason) {
			rej(new Error(closedReason));
			return;
		}
		const id = ++nextId;
		pending.set(id, {res, rej});
		try {
			ws.send(JSON.stringify(sessionId ? {id, method, params, sessionId} : {id, method, params}));
		} catch (err) {
			pending.delete(id);
			rej(err);
		}
	});
	const on = (method, fn) => {
		const arr = listeners.get(method) || [];
		arr.push(fn);
		listeners.set(method, arr);
	};

	const created = await send('Target.createTarget', {url: 'about:blank'});
	const {sessionId} = await send('Target.attachToTarget', {targetId: created.targetId, flatten: true});

	on('Inspector.targetCrashed', (params, sid) => {
		if (sid === sessionId) failPending('Renderer target crashed: ' + JSON.stringify(params || {}));
	});

	on('Runtime.exceptionThrown', (params, sid) => {
		if (sid === sessionId) pageErrors.push(params?.exceptionDetails?.text || 'exceptionThrown');
	});

	on('Fetch.requestPaused', async (params, sid) => {
		if (sid !== sessionId) return;
		const {requestId, request} = params;
		try {
			const u = new URL(request.url);
			if (u.origin === SITE) {
				const p = decodeURIComponent(u.pathname);
				if (p === '/__seed__') {
					await send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 200,
						responseHeaders: [
							{name: 'Content-Type', value: 'text/html; charset=utf-8'},
							{name: 'Cache-Control', value: 'no-store'},
						],
						body: Buffer.from('<!doctype html><meta charset="utf-8"><title>seed</title>').toString('base64'),
					}, sessionId);
					return;
				}
				const rel = (p === '/' || p === '/notes' || p === '/notes/') ? entryHtml : p;
				const full = path.resolve(REPO_DIR, '.' + rel);
				if (!full.startsWith(REPO_DIR) || !fs.existsSync(full)) {
					await send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 404,
						responseHeaders: [{name: 'Content-Type', value: 'text/plain'}],
						body: Buffer.from('not found').toString('base64'),
					}, sessionId);
					return;
				}
				const body = await readCachedBase64(full);
				await send('Fetch.fulfillRequest', {
					requestId,
					responseCode: 200,
					responseHeaders: [
						{name: 'Content-Type', value: MIME[path.extname(full)] || 'application/octet-stream'},
						{name: 'Cache-Control', value: 'no-store'},
					],
					body,
				}, sessionId);
				return;
			}
			await send('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'}, sessionId);
		} catch {
			await send('Fetch.failRequest', {requestId, errorReason: 'Failed'}, sessionId).catch(() => {});
		}
	});

	await send('Page.enable', {}, sessionId);
	await send('Runtime.enable', {}, sessionId);
	await send('HeapProfiler.enable', {}, sessionId);
	await send('Emulation.setDeviceMetricsOverride', {
		width: 390,
		height: 844,
		deviceScaleFactor: 2,
		mobile: true,
	}, sessionId);
	await send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5}, sessionId);
	await send('Fetch.enable', {patterns: [{urlPattern: '*'}]}, sessionId);

	async function evaluate(fnOrExpr, arg) {
		const expression = typeof fnOrExpr === 'function'
			? '(' + fnOrExpr.toString() + ')(' + (arg === undefined ? '' : JSON.stringify(arg)) + ')'
			: fnOrExpr;
		const out = await send('Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true,
		}, sessionId);
		if (out.exceptionDetails) {
			throw new Error(out.result?.description || out.exceptionDetails.text || 'Evaluation failed');
		}
		return out.result?.value;
	}

	async function waitFor(fn, arg, {timeout = 240000, label = 'condition'} = {}) {
		const deadline = Date.now() + timeout;
		let lastErr = null;
		while (Date.now() < deadline) {
			if (closedReason) throw new Error(closedReason);
			try {
				const val = await evaluate(fn, arg);
				if (val) return val;
			} catch (err) {
				if (closedReason) throw new Error(closedReason);
				lastErr = err;
			}
			await new Promise(r => setTimeout(r, 100));
		}
		throw new Error('Timed out waiting for ' + label + (lastErr ? ': ' + lastErr.message : ''));
	}

	async function close() {
		clearInterval(keepAlive);
		failPending('Browser closed');
		try { ws.close(); } catch {}
		if (proc.exitCode === null && proc.signalCode === null) {
			const exited = new Promise(res => proc.once('exit', res));
			try { proc.kill('SIGKILL'); } catch {}
			await exited;
		}
	}

	return {send, sessionId, evaluate, waitFor, pageErrors, close};
}

async function seedUserDataDir(userDataDir, count) {
	let corpus = buildCorpus(count);
	const page = await launchBrowser(userDataDir);
	try {
		await page.send('Page.navigate', {url: SITE + '/__seed__'}, page.sessionId);
		await page.waitFor(site => location.origin === site && location.pathname === '/__seed__' && document.readyState === 'complete', SITE, {timeout: 30000, label: 'seed page ready'});

		for (let at = 0; at < corpus.length; at += 2500) {
			await page.evaluate(async rows => {
				const workerSrc = [
					'onmessage = async e => {',
					'  try {',
					'    const enc = new TextEncoder();',
					'    const root = await navigator.storage.getDirectory();',
					'    const dir = await root.getDirectoryHandle("notes", {create: true});',
					'    for (const [name, text] of e.data) {',
					'      const h = await dir.getFileHandle(name, {create: true});',
					'      const s = await h.createSyncAccessHandle();',
					'      const b = enc.encode(text);',
					'      s.truncate(0);',
					'      s.write(b, {at: 0});',
					'      s.close();',
					'    }',
					'    postMessage({ok: true});',
					'  } catch (err) {',
					'    postMessage({ok: false, msg: String(err)});',
					'  }',
					'};',
				].join('\n');
				const blobUrl = URL.createObjectURL(new Blob([workerSrc], {type: 'text/javascript'}));
				const shards = 4;
				const per = Math.ceil(rows.length / shards);
				const parts = [];
				for (let s = 0; s < rows.length; s += per) parts.push(rows.slice(s, s + per));
				const results = await Promise.all(parts.map(part => new Promise(resolve => {
					const w = new Worker(blobUrl);
					w.onmessage = ev => { w.terminate(); resolve(ev.data?.ok === true); };
					w.onerror = () => { w.terminate(); resolve(false); };
					w.postMessage(part);
				})));
				URL.revokeObjectURL(blobUrl);
				const fastOk = results.every(Boolean);
				if (!fastOk) {
					const enc = new TextEncoder();
					const root = await navigator.storage.getDirectory();
					const dir = await root.getDirectoryHandle('notes', {create: true});
					for (let i = 0; i < rows.length; i += 100) {
						await Promise.all(rows.slice(i, i + 100).map(async ([name, text]) => {
							const h = await dir.getFileHandle(name, {create: true});
							const w = await h.createWritable();
							await w.write(enc.encode(text));
							await w.close();
						}));
					}
				}
				return true;
			}, corpus.slice(at, at + 2500));
		}
	} finally {
		corpus = null;
		await page.close();
	}
}

async function runScrollOnSeededProfile(userDataDir, count) {
	const page = await launchBrowser(userDataDir);
	try {
		await page.send('Page.navigate', {url: SITE + '/notes'}, page.sessionId);
		await page.waitFor(() => {
			if (location.pathname !== '/notes') return false;
			for (const id of ['recovery-overlay', 'restore-banner']) document.getElementById(id)?.remove();
			const o = document.getElementById('confirm-overlay');
			if (o && !o.inert && o.getAttribute('aria-hidden') !== 'true') {
				document.getElementById('confirm-accept')?.click();
			}
			const s = document.getElementById('rapier-notes-surface');
			if (s && !s.hidden && document.querySelectorAll('.rapier-notes-card:not(.rapier-notes-card--unread)').length > 0) {
				return true;
			}
			const btn = document.getElementById('settings-notes-btn');
			if (btn && !document.body.classList.contains('rapier-notes-open') && (!o || o.inert)) {
				btn.click();
			}
			return false;
		}, undefined, {timeout: 90000, label: 'Notes open with first cards'});

		await page.waitFor(expected => {
			const f = globalThis.rapierNotesFacts;
			return !!f && f.open === true && !!f.reading && f.reading.complete === true &&
				!!f.library && f.library.built === true && f.library.indexed >= expected;
		}, count, {timeout: 360000, label: count + ' notes indexed'});

		await new Promise(r => setTimeout(r, 200));
		await page.send('HeapProfiler.collectGarbage', {}, page.sessionId);
		await new Promise(r => setTimeout(r, 50));

		const result = await page.evaluate(async expected => {
			const scroll = document.querySelector('.rapier-notes-scroll');
			const fab = document.querySelector('.rapier-notes-fab');
			scroll.scrollTop = 0;
			await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

			const longTasks = [];
			let observer = null;
			if (typeof PerformanceObserver === 'function') {
				try {
					observer = new PerformanceObserver(list => {
						for (const entry of list.getEntries()) {
							longTasks.push(Number(entry.duration.toFixed(2)));
						}
					});
					observer.observe({entryTypes: ['longtask']});
				} catch {}
			}

			const frames = [];
			const scrollTops = [];
			const scrollHeights = [];
			const fabTops = [];
			const longFrames = [];

			const stepPx = Math.max(240, Math.round(scroll.clientHeight * 0.7));
			let prevNow = null;
			let doneTicks = 0;

			return await new Promise((resolve, reject) => {
				const startedAt = performance.now();
				function step(now) {
					if (now - startedAt > 1200000) {
						if (observer) observer.disconnect();
						reject(new Error('Scroll timed out'));
						return;
					}
					if (prevNow !== null) {
						const dt = now - prevNow;
						frames.push(dt);
						if (dt > 50) {
							longFrames.push({
								frame: frames.length,
								dt: Number(dt.toFixed(2)),
								scrollTop: Math.round(scroll.scrollTop),
								scrollHeight: Math.round(scroll.scrollHeight),
								cards: document.querySelectorAll('.rapier-notes-card').length,
							});
						}
					}
					prevNow = now;

					const st = scroll.scrollTop;
					const sh = scroll.scrollHeight;
					const ch = scroll.clientHeight;
					const ft = fab ? (parseFloat(fab.style.top) || 0) : 0;

					scrollTops.push(st);
					scrollHeights.push(sh);
					fabTops.push(ft);

					const maxTop = Math.max(0, sh - ch);
					const grids = [...document.querySelectorAll('.rapier-notes-section:not([hidden]) .rapier-notes-grid')];
					const totalCards = grids.reduce((s, g) => s + g.querySelectorAll('.rapier-notes-card').length, 0);
					if (totalCards >= expected && st >= maxTop - 2) {
						doneTicks++;
						if (doneTicks >= 3) {
							if (observer) observer.disconnect();
							let scrollTopBackwards = 0, maxScrollTopBackJump = 0;
							let scrollHeightShrinks = 0, maxScrollHeightShrink = 0;
							let fabBackwards = 0, maxFabBackJump = 0;
							for (let i = 1; i < scrollTops.length; i++) {
								if (scrollTops[i] + 0.5 < scrollTops[i - 1]) {
									scrollTopBackwards++;
									maxScrollTopBackJump = Math.max(maxScrollTopBackJump, scrollTops[i - 1] - scrollTops[i]);
								}
								if (scrollHeights[i] + 0.5 < scrollHeights[i - 1]) {
									scrollHeightShrinks++;
									maxScrollHeightShrink = Math.max(maxScrollHeightShrink, scrollHeights[i - 1] - scrollHeights[i]);
								}
								if (fabTops[i] + 1 < fabTops[i - 1]) {
									fabBackwards++;
									maxFabBackJump = Math.max(maxFabBackJump, fabTops[i - 1] - fabTops[i]);
								}
							}
							const sorted = [...frames].sort((a, b) => a - b);
							const pct = p => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length - 1) * p))] : 0;
							const droppedFrames = frames.reduce((sum, dt) => sum + Math.max(0, Math.round(dt / (1000 / 60)) - 1), 0);
							const framesOver25ms = frames.filter(dt => dt > 25).length;
							const framesOver50ms = frames.filter(dt => dt > 50).length;
							const sortedTasks = [...longTasks].sort((a, b) => a - b);
							resolve({
								expected,
								totalCards,
								durationMs: Number((now - startedAt).toFixed(2)),
								frameCount: frames.length,
								medianFrameMs: Number(pct(0.5).toFixed(2)),
								p95FrameMs: Number(pct(0.95).toFixed(2)),
								p99FrameMs: Number(pct(0.99).toFixed(2)),
								longestFrameMs: Number((sorted.at(-1) || 0).toFixed(2)),
								droppedFrames,
								framesOver25ms,
								framesOver50ms,
								longTaskCount: longTasks.length,
								longestLongTaskMs: Number((sortedTasks.at(-1) || 0).toFixed(2)),
								finalScrollTop: Math.round(st),
								finalScrollHeight: Math.round(sh),
								clientHeight: Math.round(ch),
								scrollTopBackwards,
								maxScrollTopBackJump: Number(maxScrollTopBackJump.toFixed(2)),
								scrollHeightShrinks,
								maxScrollHeightShrink: Number(maxScrollHeightShrink.toFixed(2)),
								fabBackwards,
								maxFabBackJump: Number(maxFabBackJump.toFixed(2)),
								longFramesSample: longFrames.slice(0, 10),
							});
							return;
						}
					} else {
						doneTicks = 0;
						if (st < maxTop) {
							scroll.scrollTop = Math.min(maxTop, st + stepPx);
						}
					}
					requestAnimationFrame(step);
				}
				requestAnimationFrame(step);
			});
		}, count);

		return {...result, loadAvg: os.loadavg().map(n => Number(n.toFixed(2))), cpus: os.cpus().length, pageErrors: page.pageErrors};
	} finally {
		await page.close();
	}
}

export async function measureMasonryScroll(count) {
	ensureFreshBundle();
	const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rapier-masonry-' + count + '-'));
	try {
		await seedUserDataDir(userDataDir, count);
		let lastErr = null;
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				return await runScrollOnSeededProfile(userDataDir, count);
			} catch (err) {
				lastErr = err;
				const msg = String(err?.message || err);
				if (attempt < 3 && /crashed|closed|exited/i.test(msg)) {
					await new Promise(r => setTimeout(r, 3000));
					continue;
				}
				throw err;
			}
		}
		throw lastErr;
	} finally {
		await fsp.rm(userDataDir, {recursive: true, force: true, maxRetries: 4, retryDelay: 100});
	}
}

const recorded = {};
function recordOut(count, res) {
	recorded[count] = res;
	if (process.env.RAPIER_MASONRY_OUT) {
		fs.writeFileSync(process.env.RAPIER_MASONRY_OUT, JSON.stringify(recorded, null, 2));
	}
}

const MAX_FRAME_BUDGET_MS = Number(process.env.RAPIER_MASONRY_MAX_FRAME_MS || 50);

test('masonry scroll witness over 2,000 notes derives top to bottom without scrollbar jumps', {timeout: 600000}, async t => {
	const res = await measureMasonryScroll(2000);
	recordOut(2000, res);
	t.diagnostic('2000 notes: duration=' + res.durationMs + 'ms longestFrame=' + res.longestFrameMs + 'ms dropped=' + res.droppedFrames + ' longTasks=' + res.longTaskCount + ' longestLongTask=' + res.longestLongTaskMs + 'ms fabBackwards=' + res.fabBackwards);
	assert.deepEqual(res.pageErrors, []);
	assert.equal(res.totalCards, 2000);
	assert.ok(res.finalScrollTop >= res.finalScrollHeight - res.clientHeight - 2);
	assert.equal(res.scrollTopBackwards, 0);
	assert.equal(res.scrollHeightShrinks, 0);
	assert.equal(res.fabBackwards, 0);
	if (process.env.RAPIER_MASONRY_STRICT_50 === '1') {
		assert.ok(res.longestFrameMs <= MAX_FRAME_BUDGET_MS, 'longest frame ' + res.longestFrameMs + 'ms > ' + MAX_FRAME_BUDGET_MS + 'ms');
	}
});

test('masonry scroll witness over 5,000 notes derives top to bottom without scrollbar jumps', {timeout: 1500000}, async t => {
	const res = await measureMasonryScroll(5000);
	recordOut(5000, res);
	t.diagnostic('5000 notes: duration=' + res.durationMs + 'ms longestFrame=' + res.longestFrameMs + 'ms dropped=' + res.droppedFrames + ' longTasks=' + res.longTaskCount + ' longestLongTask=' + res.longestLongTaskMs + 'ms fabBackwards=' + res.fabBackwards);
	assert.deepEqual(res.pageErrors, []);
	assert.equal(res.totalCards, 5000);
	assert.ok(res.finalScrollTop >= res.finalScrollHeight - res.clientHeight - 2);
	assert.equal(res.scrollTopBackwards, 0);
	assert.equal(res.scrollHeightShrinks, 0);
	assert.equal(res.fabBackwards, 0);
	if (process.env.RAPIER_MASONRY_STRICT_50 === '1') {
		assert.ok(res.longestFrameMs <= MAX_FRAME_BUDGET_MS, 'longest frame ' + res.longestFrameMs + 'ms > ' + MAX_FRAME_BUDGET_MS + 'ms');
	}
});
