import {spawn, execFileSync, spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile, readdir, mkdir, writeFile, rm, cp} from 'node:fs/promises';
import {existsSync, readdirSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, readlinkSync, realpathSync} from 'node:fs';
import {extname, join, resolve, dirname, basename} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {WITNESSES} from './verification.mjs';
import {DOORS, doorAssetPath} from '../door-worker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.RAPIER_WITNESS_OUT ? resolve(process.env.RAPIER_WITNESS_OUT) : join(ROOT, 'dist', 'witness');
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'};
const VIEWPORT = {width: 390, height: 844, deviceScaleFactor: 3, mobile: true};
const PHONE_MEDIA = [{name: 'hover', value: 'none'}, {name: 'any-hover', value: 'none'},
	{name: 'pointer', value: 'coarse'}, {name: 'any-pointer', value: 'coarse'}];
const WITNESS_TIMEOUT_MS = Number(process.env.RAPIER_WITNESS_TIMEOUT_MS || 90_000);
const WITNESS_TIMEOUT_SET = process.env.RAPIER_WITNESS_TIMEOUT_MS != null;
const SETTLE_FRAME_BOUND_MS = 10_000;
const STALL_MS = 30_000;
let lastAnswer = 0;
const DEFAULT_LOCK = '/tmp/claude-0/witness.lock';
const LOCK_CONFLICT = 75;
const LOCK_HEARTBEAT_MS = Number(process.env.RAPIER_WITNESS_LOCK_HEARTBEAT_MS) || 30_000;
export const DEFAULT_SHARDS = 2;

function lockPath() { return process.env.RAPIER_WITNESS_LOCK || DEFAULT_LOCK; }
function holderPath(lock) { return lock + '.holder'; }

export function pinnedBrowserProduct() {
	const toolchain = JSON.parse(readFileSync(join(ROOT, 'tools', 'toolchain.json'), 'utf8'));
	return toolchain.chromium.product;
}

export function chromePath() {
	if (process.env.RAPIER_CHROME && existsSync(process.env.RAPIER_CHROME)) return process.env.RAPIER_CHROME;
	const version = pinnedBrowserProduct().replace(/^Chrome\//, '');
	const installed = join('/home/user/cft/chrome', 'linux-' + version, 'chrome-linux64', 'chrome');
	if (existsSync(installed)) return installed;
	const pw = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
	const pinned = join(pw, 'chrome-for-testing-' + pinnedBrowserProduct().replace(/^Chrome\//, ''), 'chrome-linux64', 'chrome');
	if (existsSync(pinned)) return pinned;
	if (existsSync(pw)) {
		const dirs = readdirSync(pw).sort().reverse();
		for (const d of dirs) if (d.startsWith('chromium-') && !d.includes('headless')) {
			for (const p of [join(pw, d, 'chrome-linux64', 'chrome'), join(pw, d, 'chrome-linux', 'chrome')]) if (existsSync(p)) return p;
		}
		for (const d of dirs) if (d.startsWith('chromium_headless_shell-') || d.startsWith('chromium-headless-shell-')) {
			for (const p of [
				join(pw, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
				join(pw, d, 'chrome-linux', 'headless_shell'),
				join(pw, d, 'chrome-headless-shell'),
			]) if (existsSync(p)) return p;
		}
	}
	for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'chrome-headless-shell']) {
		try { return execFileSync('which', [name], {encoding: 'utf8'}).trim(); } catch {}
	}
	throw new Error('No Chromium found. Set RAPIER_CHROME.');
}

async function sendStreamed(res, type, body) {
	res.writeHead(200, {'content-type': type, 'cache-control': 'no-store'});
	if (type !== MIME['.html']) { res.end(body); return; }
	for (let at = 0; at < body.length; at += 16384) {
		res.write(body.subarray(at, at + 16384));
		await new Promise(r => setTimeout(r, 5));
	}
	res.end();
}

function serve(root, frozen = new Map(), fallbackRoot = null) {
	return new Promise((ok) => {
		const server = createServer(async (req, res) => {
			const url = new URL(req.url, 'http://127.0.0.1');
			let path = decodeURIComponent(url.pathname);
			if (path === '/') path = frozen.has(resolve(root, 'rapier.html')) ? '/rapier.html' : '/index.html';
			else if (DOORS[path.replace(/\/+$/, '')]) path = doorAssetPath(path.replace(/\/+$/, ''));
			const file = resolve(root, '.' + path);
			if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
			const door = url.pathname.replace(/\/+$/, '');
			const snapshot = frozen.get(file);
			if (snapshot) { await sendStreamed(res, MIME[extname(file)] || 'application/octet-stream', snapshot); return; }
			const candidates = [file];
			if (fallbackRoot && path !== '/rapier.html') {
				const fallback = resolve(fallbackRoot, '.' + path);
				if (fallback.startsWith(fallbackRoot)) candidates.push(fallback);
			}
			for (const source of candidates) {
				try {
					for (let waited = 0; existsSync(source + '.hold') && waited < 120_000; waited += 50) await new Promise(r => setTimeout(r, 50));
					if (existsSync(source + '.hold')) { res.writeHead(504); res.end('held for 120 s and never released: ' + path); return; }
					const body = await readFile(source);
					await sendStreamed(res, MIME[extname(file)] || 'application/octet-stream', body);
					return;
				} catch {}
			}
			res.writeHead(404); res.end();
		});
		server.listen(0, '127.0.0.1', () => ok({server, origin: `http://127.0.0.1:${server.address().port}`}));
	});
}

async function launch(profile) {
	const webgpu = process.env.RAPIER_WITNESS_WEBGPU === '1';
	const executable = chromePath(), env = {...process.env};
	if (!/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '')) env.LC_ALL = 'C.UTF-8';
	const hardwareFlags = webgpu && process.env.RAPIER_WITNESS_GPU_FLAGS ? process.env.RAPIER_WITNESS_GPU_FLAGS.split(/\s+/).filter(Boolean) : null;
	if (webgpu && !hardwareFlags && !env.VK_DRIVER_FILES && !env.VK_ICD_FILENAMES) {
		const icd = join(dirname(realpathSync(executable)), 'vk_swiftshader_icd.json');
		if (existsSync(icd)) env.VK_ICD_FILENAMES = icd;
	}
	const headful = process.env.RAPIER_WITNESS_HEADFUL === '1';
	const sandbox = process.env.RAPIER_WITNESS_CHROMIUM_SANDBOX;
	if (sandbox !== undefined && sandbox !== '0' && sandbox !== '1') throw new Error('RAPIER_WITNESS_CHROMIUM_SANDBOX must be 0 or 1');
	const proc = spawn(executable, [...(headful ? ['--no-first-run', '--no-default-browser-check', '--password-store=basic', '--use-mock-keychain'] : ['--headless=new']), ...(sandbox === '1' ? [] : ['--no-sandbox']), ...(webgpu ? hardwareFlags || ['--enable-unsafe-webgpu', '--use-angle=vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface', '--use-webgpu-adapter=swiftshader'] : ['--disable-gpu']), '--disable-dev-shm-usage', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--hide-scrollbars', '--disable-field-trial-config', ...(webgpu ? ['--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE'] : []), '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe'], env});
	const ws = await new Promise((ok, no) => {
		let err = '';
		const t = setTimeout(() => no(new Error('Chromium did not expose DevTools within 30 s\n' + err.slice(-2000))), 30_000);
		proc.stderr.on('data', (d) => { err += d; const m = err.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(t); ok(m[1]); } });
		proc.on('exit', (code) => { clearTimeout(t); no(new Error('Chromium exited ' + code + '\n' + err.slice(-2000))); });
	});
	const http = ws.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
	const socket = new WebSocket(ws);
	await withTimeout(new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; }), 10_000, 'browser DevTools connection');
	const version = await (await fetch(http + '/json/version')).json();
	let id = 0; const pending = new Map();
	socket.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
	const send = (method, params = {}) => new Promise((ok, no) => { const i = ++id; pending.set(i, (m) => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result)); socket.send(JSON.stringify({id: i, method, params})); });
	return {proc, http, send, browser: version.Browser || 'unknown', protocol: version['Protocol-Version'] || ''};
}

class Page {
	constructor(socket, log) { this.ws = socket; this.log = log; this.id = 0; this.pending = new Map(); this.console = []; this.exceptions = []; this.listeners = [];
		socket.onmessage = (e) => {
			const m = JSON.parse(e.data);
			if (m.id && this.pending.has(m.id)) { lastAnswer = performance.now(); this.pending.get(m.id)(m); this.pending.delete(m.id); return; }
			if (m.method === 'Runtime.consoleAPICalled') this.console.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
			if (m.method === 'Runtime.exceptionThrown') this.exceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
			for (const l of this.listeners) l(m);
		};
		socket.onclose = (e) => this.markClosed('closed (' + (e && e.code) + ')');
		socket.onerror = () => this.markClosed('errored');
	}
	send(method, params = {}) { return new Promise((ok, no) => { if (this.closed) return no(new Error(method + ': DevTools connection closed')); const id = ++this.id; this.pending.set(id, (m) => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result)); this.ws.send(JSON.stringify({id, method, params})); }); }
	markClosed(reason) { if (this.closed) return; this.closed = reason || 'closed'; for (const [id, settle] of this.pending) { this.pending.delete(id); settle({error: {message: 'DevTools connection ' + this.closed}}); } }
	once(method, timeout = 30_000) { return new Promise((ok, no) => { const t = setTimeout(() => { this.listeners.splice(this.listeners.indexOf(l), 1); no(new Error('timeout waiting ' + method)); }, timeout); const l = (m) => { if (m.method === method) { clearTimeout(t); this.listeners.splice(this.listeners.indexOf(l), 1); ok(m.params); } }; this.listeners.push(l); }); }
	async init(cpuRate = 1) {
		this.cpuRate = cpuRate;
		await this.send('Emulation.setCPUThrottlingRate', {rate: cpuRate});
		await this.send('Page.enable'); await this.send('Runtime.enable'); await this.send('Log.enable');
		await this.send('Emulation.setDeviceMetricsOverride', VIEWPORT);
		try {
			const {windowId, bounds} = await this.send('Browser.getWindowForTarget');
			if (bounds.width < 1400 || bounds.height < 1100) await this.send('Browser.setWindowBounds', {windowId, bounds: {width: Math.max(bounds.width, 1400), height: Math.max(bounds.height, 1100)}});
		} catch (_) {}
		await this.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
		await this.send('Emulation.setEmulatedMedia', {features: PHONE_MEDIA});
		const {product} = await this.send('Browser.getVersion');
		const major = /\/(\d+)\./.exec(String(product || ''))?.[1] || '140';
		await this.send('Emulation.setUserAgentOverride', {userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + major + '.0 Mobile Safari/537.36'});
	}
	async goto(url) {
		const loaded = this.once('Page.loadEventFired', 60_000); await this.send('Page.navigate', {url}); await loaded;
		await this.runtimeSettled();
		const observed = await this.evalFn(features => Object.fromEntries(features.map(({name, value}) =>
			['(' + name + ': ' + value + ')', matchMedia('(' + name + ': ' + value + ')').matches])), PHONE_MEDIA);
		this.mediaObservations.push({targetId: this.targetId, url, observed});
		if (!Object.values(observed).every(value => value === true))
			throw new Error('native phone media contract refused: ' + JSON.stringify(observed));
	}
	async portablePictures() {
		await this.send('Page.addScriptToEvaluateOnNewDocument', {source: 'window.__rapierPortablePicturesTest = true;'});
		await this.send('Runtime.evaluate', {expression: 'window.__rapierPortablePicturesTest = true;'});
	}
	async withoutJxlDecoder() {
		const source = `(() => { const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
			Object.defineProperty(HTMLImageElement.prototype, 'src', {configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, /^data:image\\/jxl/i.test(String(v)) ? 'data:image/jxl;base64,AAAA' : v); }});
			window.ImageDecoder = undefined; const bitmap = window.createImageBitmap;
			window.createImageBitmap = function (image, ...rest) { return image instanceof Blob && /jxl/i.test(image.type) ? Promise.reject(new DOMException('no JPEG XL decoder', 'InvalidStateError')) : bitmap.call(this, image, ...rest); }; })();`;
		await this.send('Page.addScriptToEvaluateOnNewDocument', {source});
		const loaded = this.once('Page.loadEventFired', 60_000); await this.send('Page.reload', {}); await loaded;
		await this.runtimeSettled();
	}
	async waterUnfiltered() {
		await this.send('Page.addScriptToEvaluateOnNewDocument', {source: 'window.__rapierWaterUnfilteredTest = true;'});
		const loaded = this.once('Page.loadEventFired', 60_000); await this.send('Page.reload', {}); await loaded;
		await this.runtimeSettled();
	}
	async runtimeSettled() {
		await this.eval('typeof _rapierRuntimeReady === "undefined" ? true : _rapierRuntimeReady');
		await this.eval('typeof RapierParts === "undefined" || globalThis.RapierAgentBrowser ? true : RapierParts.need("agent").then(() => true, () => true)');
	}
	async eval(expression) {
		const guarded = `(async () => { const v = await (${expression}); if (typeof v === 'string' && v.length > 2 * 1024 * 1024) { window.__rapierEvalStash = v; return {__rapierStash: v.length}; } return v; })()`;
		const r = await this.send('Runtime.evaluate', {expression: guarded, awaitPromise: true, returnByValue: true});
		if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
		const value = r.result.value;
		if (value && typeof value === 'object' && Number.isSafeInteger(value.__rapierStash)) {
			const total = value.__rapierStash, step = 1024 * 1024, parts = [];
			for (let at = 0; at < total; at += step) {
				const slice = await this.send('Runtime.evaluate', {expression: `window.__rapierEvalStash.slice(${at}, ${at + step})`, returnByValue: true});
				parts.push(slice.result.value);
			}
			await this.send('Runtime.evaluate', {expression: 'delete window.__rapierEvalStash', returnByValue: true});
			return parts.join('');
		}
		return value;
	}
	evalFn(fn, ...args) { return this.eval(`(${fn.toString()})(...${JSON.stringify(args)})`); }
	async waitFor(expression, {timeout = 15_000, every = 100, label = expression} = {}) {
		const end = Date.now() + timeout * Math.max(1, this.cpuRate || 1);
		while (Date.now() < end) {
			const slice = Math.max(every, Math.min(2_000, end - Date.now()));
			const v = await this.eval(`new Promise(__rwDone => {
				const __rwStop = performance.now() + ${slice}, __rwState = {busy: false, dirty: false, ended: false, next: 0, timer: 0};
				let __rwWatch = null;
				const __rwEnd = v => { __rwState.ended = true; if (__rwWatch) __rwWatch.disconnect(); clearTimeout(__rwState.timer); __rwDone(v); };
				const __rwSoon = () => { if (__rwState.ended) return; if (__rwState.busy) { __rwState.dirty = true; return; } clearTimeout(__rwState.timer); __rwState.timer = setTimeout(__rwRun, Math.max(0, __rwState.next - performance.now())); };
				const __rwRun = async () => {
					if (__rwState.ended || __rwState.busy) return;
					__rwState.busy = true; clearTimeout(__rwState.timer);
					const begun = performance.now(); let v;
					try { v = await (${expression}); } catch (_) { v = undefined; }
					const now = performance.now();
					__rwState.busy = false; __rwState.next = now + 4 * (now - begun);
					if (v) return __rwEnd(v);
					if (now >= __rwStop) return __rwEnd(undefined);
					__rwState.timer = setTimeout(__rwRun, Math.min(${every}, __rwStop - now));
					if (__rwState.dirty) { __rwState.dirty = false; __rwSoon(); }
				};
				try { __rwWatch = new MutationObserver(__rwSoon); __rwWatch.observe(document, {subtree: true, childList: true, attributes: true, characterData: true}); } catch (_) {}
				__rwRun();
			})`).catch(() => undefined);
			if (v) return v;
		}
		throw new Error('waitFor timed out: ' + label);
	}
	sleep(ms) { return sleep(ms); }
	async settle({timeout = 2500, rounds = 1} = {}) {
		const end = Date.now() + timeout;
		let clean = 0;
		while (Date.now() < end) {
			const quiet = await this.onFrame(this.evalFn(() => new Promise(done => {
				setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => {
					done(document.getAnimations().every(a => {
						if (a.playState !== 'running') return true;
						if (a.timeline && typeof DocumentTimeline === 'function' && !(a.timeline instanceof DocumentTimeline)) return true;
						const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
						return !!t && t.iterations === Infinity;
					}));
				})), 0);
			})).catch(() => true), 'settle');
			if (quiet && await this.evalFn(() => !!(globalThis.rapierNotesFacts && globalThis.rapierNotesFacts.writes > 0)).catch(() => false)) { await sleep(25); continue; }
			clean = quiet ? clean + 1 : 0;
			if (clean >= rounds) return true;
		}
		return false;
	}
	async onFrame(promise, step) {
		const bound = SETTLE_FRAME_BOUND_MS * Math.max(1, this.cpuRate || 1);
		const late = Symbol('late');
		const within = (waited) => { let timer; return Promise.race([waited, new Promise((r) => { timer = setTimeout(() => r(late), bound); })]).finally(() => clearTimeout(timer)); };
		const value = await within(promise);
		if (value !== late) return value;
		const state = await within(this.visibility());
		if (state === 'hidden') throw new Error(step + ': the page is hidden (document.visibilityState "hidden"), so it runs no animation frame; the step before this one hid it (a tapped link opening a new tab?)');
		if (state === late) throw new Error(step + ': no animation frame in ' + bound + ' ms and the page did not answer in ' + bound + ' ms more: its main thread is busy');
		throw new Error(step + ': no animation frame in ' + bound + ' ms on a page whose document.visibilityState is ' + JSON.stringify(state));
	}
	visibility() { return this.send('Runtime.evaluate', {expression: 'document.visibilityState', returnByValue: true}).then((r) => r.result.value, () => null); }
	async refuseHidden(step) {
		if (await this.onFrame(this.visibility(), step) === 'hidden') throw new Error(step + ': the page is hidden (document.visibilityState "hidden"); input sent now would wait for a frame that never comes and land later somewhere else. The step before this one hid it (a tapped link opening a new tab?)');
	}
	input(method, params) { return this.onFrame(this.send(method, params), method.replace('Input.dispatch', '').replace('Event', '').toLowerCase() + ' ' + params.type); }
	waitFn(fn, ...args) { return this.waitFor(`(${fn.toString()})(...${JSON.stringify(args)})`, {label: fn.toString().replace(/\s+/g, ' ').slice(0, 90)}); }
	async rect(selector, index = 0) {
		const r = await this.evalFn((s, i) => { const el = document.querySelectorAll(s)[i]; if (!el) return null; const b = el.getBoundingClientRect(); return {x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2}; }, selector, index);
		if (!r) throw new Error('no element ' + selector + (index ? '[' + index + ']' : ''));
		return r;
	}
	async touch(type, points, modifiers = 0) { if (type === 'touchStart') await this.refuseHidden('touch'); await this.input('Input.dispatchTouchEvent', {type, touchPoints: points.map((p) => ({x: Math.round(p.x), y: Math.round(p.y), radiusX: p.r ?? p.radiusX ?? 8, radiusY: p.r ?? p.radiusY ?? 8, force: p.force ?? 0.6, id: p.id ?? 0})), modifiers}); }
	async reach(selector) {
		const opened = await this.evalFn(s => { const el = document.querySelector(s); const shell = el?.closest('.settings-disclosure[data-open="false"]'); if (!shell) return false; const title = document.querySelector('[aria-controls="' + shell.id + '"]'); if (!title) return false; title.click(); return true; }, selector);
		if (opened) {
			await this.waitFn(s => document.querySelector(s)?.closest('.settings-disclosure')?.dataset.open === 'true', selector);
			await this.settle();
		}
		await this.evalFn(s => { const el = document.querySelector(s); if (!el) return; const b = el.getBoundingClientRect(), cx = b.x + b.width / 2, cy = b.y + b.height / 2; if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) el.scrollIntoView({block: 'nearest', inline: 'nearest'}); }, selector);
	}
	async tap(x, y, {hold = 40, modifiers = 0} = {}) { if (typeof x === 'string') { await this.reach(x); const r = await this.rect(x); x = r.cx; y = r.cy; } await this.touch('touchStart', [{x, y}], modifiers); await sleep(hold); await this.touch('touchEnd', [], modifiers); }
	async longPress(x, y, ms = 600) { await this.touch('touchStart', [{x, y}]); await sleep(ms); await this.touch('touchEnd', []); }
	async mouseClick(x, y) {
		await this.refuseHidden('mouse');
		await this.input('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await this.input('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
		await sleep(30);
		await this.input('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1});
	}
	async drag(points, {steps = 8, pause = 16, holdStart = 30, holdEnd = 30} = {}) {
		await this.touch('touchStart', [points[0]]); await sleep(holdStart);
		let a = points[0], frame = 0;
		for (let i = 1; i < points.length; i++) {
			const b = typeof points[i] === 'function' ? await points[i]() : points[i];
			for (let s = 1; s <= steps; s++) {
				const k = s / steps, pt = {x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k};
				if (a.force !== undefined || b.force !== undefined) { const af = a.force ?? b.force, bf = b.force ?? a.force; pt.force = af + (bf - af) * k; }
				frame = await this.onFrame(this.evalFn((previous, gap) => new Promise(done => {
					const next = now => { if (now > previous && now - previous >= gap) done(now); else requestAnimationFrame(next); };
					requestAnimationFrame(next);
				}), frame, pause), 'drag move');
				await this.touch('touchMove', [pt]);
			}
			a = b;
		}
		await sleep(holdEnd);
		await this.onFrame(this.evalFn(() => new Promise(requestAnimationFrame)), 'drag release');
		await this.touch('touchEnd', []);
	}
	async swipe(x, y, {yDistance = 0, xDistance = 0, speed = 800, touch = false} = {}) {
		await this.send('Input.synthesizeScrollGesture', {x, y, xDistance, yDistance, speed,
			gestureSourceType: touch ? 'touch' : 'default', preventFling: true, repeatCount: 0});
	}
	async pinch(center, fromSpan, toSpan, {steps = 10, pause = 16} = {}) {
		const pts = (span) => [{id: 0, x: center.x - span / 2, y: center.y}, {id: 1, x: center.x + span / 2, y: center.y}];
		await this.touch('touchStart', pts(fromSpan)); await sleep(30);
		for (let s = 1; s <= steps; s++) { await this.touch('touchMove', pts(fromSpan + (toSpan - fromSpan) * (s / steps))); await sleep(pause); }
		await this.touch('touchEnd', []);
	}
	async type(text) { await this.send('Input.insertText', {text}); }
	async key(key, {code = key, keyCode, text} = {}) { const kc = keyCode ?? {Enter: 13, Escape: 27, Backspace: 8, Delete: 46, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40}[key]; await this.send('Input.dispatchKeyEvent', {type: 'keyDown', key, code, windowsVirtualKeyCode: kc, ...(text ? {text, unmodifiedText: text} : {})}); await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: kc}); }
	async screenshot(name) { await mkdir(OUT, {recursive: true}); const r = await this.send('Page.captureScreenshot', {format: 'png'}); const p = join(OUT, name.replace(/[^a-z0-9_.-]+/gi, '-') + '.png'); await writeFile(p, Buffer.from(r.data, 'base64')); return p; }
	async close() { const closed = new Promise((r) => this.ws.addEventListener('close', () => r(), {once: true})); this.ws.close(); await Promise.race([closed, sleep(1000)]); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lateRefusals = [];
process.on('unhandledRejection', (reason) => { lateRefusals.push(String(reason && reason.stack || reason)); });
const withTimeout = (p, ms, label) => {
	let timer;
	return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout: ' + label)), ms); })])
		.finally(() => clearTimeout(timer));
};
async function sha256(path) { const {createHash} = await import('node:crypto'); return createHash('sha256').update(await readFile(path)).digest('hex'); }

async function openPage(browser, url, sharedContext, {persistentProfile = false} = {}) {
	if (typeof persistentProfile !== 'boolean') throw new TypeError('persistentProfile must be a boolean');
	if (persistentProfile && sharedContext != null) throw new TypeError('A persistent profile cannot use an isolated shared context');
	const browserContextId = persistentProfile ? undefined : sharedContext || (await browser.send('Target.createBrowserContext')).browserContextId;
	try { await browser.send('Browser.setDownloadBehavior', {behavior: 'deny', browserContextId}); } catch (_) {}
	const {targetId} = await browser.send('Target.createTarget', {url: 'about:blank', browserContextId});
	const list = await (await fetch(browser.http + '/json/list')).json();
	const target = list.find((t) => t.id === targetId);
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await withTimeout(new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; }), 10_000, 'page DevTools connection');
	const page = new Page(socket);
	page.targetId = targetId; page.browserContextId = browserContextId;
	page.mediaObservations = browser.mediaObservations ||= [];
	await page.init(browser.cpuRate || 1);
	if (process.env.RAPIER_WITNESS_WEBGPU === '1') await page.send('Page.addScriptToEvaluateOnNewDocument', {source: 'window.__rapierWaterSoftwareTest = true;'});
	if (url) await page.goto(url);
	return page;
}

async function scrubPages(pages) {
	for (const p of pages) {
		try {
			await withTimeout(p.evalFn(async () => {
				try {
					if (navigator.serviceWorker) {
						const regs = await navigator.serviceWorker.getRegistrations();
						await Promise.all(regs.map((r) => r.unregister()));
					}
				} catch {}
				try {
					if (window.caches) {
						const keys = await caches.keys();
						await Promise.all(keys.map((k) => caches.delete(k)));
					}
				} catch {}
				try { localStorage.clear(); sessionStorage.clear(); } catch {}
			}), 3000, 'scrub origin state');
		} catch {}
	}
}

async function resetOrigin(browser, origin) {
	try {
		await withTimeout(browser.send('Storage.clearDataForOrigin', {
			origin,
			storageTypes: 'cookies,file_systems,indexeddb,local_storage,shader_cache,websql,service_workers,cache_storage,interest_groups,shared_storage,storage_buckets',
		}), 3000, 'reset origin state');
	} catch {}
}

function seededShuffle(items, seed) {
	const a = items.slice();
	let s = (Number(seed) >>> 0) || 1;
	const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rnd() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}

function loadTimings() {
	const candidates = [
		join(OUT, 'witness.json'),
		join(ROOT, 'docs', 'witness.json'),
		resolve(ROOT, '..', 'docs', 'witness.json'),
	];
	for (const p of candidates) {
		if (!existsSync(p)) continue;
		try {
			const json = JSON.parse(readFileSync(p, 'utf8'));
			const map = {};
			for (const row of json.results || []) if (row && row.name) map[row.name] = Number(row.ms) || 0;
			if (Object.keys(map).length) return map;
		} catch {}
	}
	return {};
}

export function assignShards(names, n, {timings = {}, shuffleSeed = null} = {}) {
	if (n <= 1) return [names.slice()];
	let ordered;
	if (shuffleSeed != null && shuffleSeed !== '') ordered = seededShuffle(names, shuffleSeed);
	else if (timings && Object.keys(timings).length) {
		ordered = names.slice().sort((a, b) => (timings[b] || 0) - (timings[a] || 0) || (a < b ? -1 : a > b ? 1 : 0));
	} else ordered = names.slice();
	const shards = Array.from({length: n}, () => []);
	ordered.forEach((name, i) => shards[i % n].push(name));
	return shards;
}

function listWitnessFiles() {
	return WITNESSES.map(name => name + '.mjs');
}

function chooseFiles(names) {
	const files = listWitnessFiles();
	const chosen = names.length ? files.filter((f) => names.some((n) => f === n || f.startsWith(n) || f === n + '.mjs')) : files;
	for (const n of names) if (!files.some((f) => f === n || f.startsWith(n) || f === n + '.mjs')) { console.error('no witness matches ' + n); process.exit(2); }
	if (!chosen.length) { console.error('no witnesses under tools/witnesses'); process.exit(2); }
	return chosen;
}

function writeHolder(lock) {
	writeFileSync(holderPath(lock), JSON.stringify({
		pid: process.pid,
		argv: process.argv,
		since: new Date().toISOString(),
	}) + '\n');
}

function readHolder(lock) {
	try { return JSON.parse(readFileSync(holderPath(lock), 'utf8')); } catch { return null; }
}

function removeHolder(lock) {
	try { unlinkSync(holderPath(lock)); } catch {}
}

function isAncestorPid(pid) {
	if (!pid || pid === process.pid) return false;
	let current = process.ppid;
	const seen = new Set();
	while (current && current > 1 && !seen.has(current)) {
		if (current === pid) return true;
		seen.add(current);
		try {
			const status = readFileSync('/proc/' + current + '/status', 'utf8');
			const m = status.match(/^PPid:\s+(\d+)/m);
			current = m ? Number(m[1]) : 0;
		} catch { return false; }
	}
	return false;
}

function ancestorHoldingLock(lock) {
	let target;
	try { target = realpathSync(lock); } catch { target = lock; }
	let pid = process.ppid;
	const seen = new Set();
	while (pid > 1 && !seen.has(pid)) {
		seen.add(pid);
		try {
			const fdDir = '/proc/' + pid + '/fd';
			for (const fd of readdirSync(fdDir)) {
				try {
					const link = readlinkSync(join(fdDir, fd));
					if (link === lock || link === target) return pid;
				} catch {}
			}
		} catch {}
		try {
			const status = readFileSync('/proc/' + pid + '/status', 'utf8');
			const m = status.match(/^PPid:\s+(\d+)/m);
			pid = m ? Number(m[1]) : 0;
		} catch { break; }
	}
	return null;
}

function installHolderCleanup(lock) {
	writeHolder(lock);
	const clean = () => { try { removeHolder(lock); } catch {} };
	process.on('exit', clean);
	for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		process.on(sig, () => { clean(); process.exit(sig === 'SIGINT' ? 130 : 143); });
	}
}

function acquireHarnessLock() {
	if (process.env.RAPIER_WITNESS_LOCKED === '1') {
		installHolderCleanup(lockPath());
		return 'locked';
	}
	const path = lockPath();
	mkdirSync(dirname(path), {recursive: true});
	if (!existsSync(path)) writeFileSync(path, '');
	const env = {...process.env, RAPIER_WITNESS_LOCKED: '1'};
	const nodeArgs = [process.execPath, ...process.argv.slice(1)];
	const trial = spawnSync('flock', ['-n', '-E', String(LOCK_CONFLICT), path, ...nodeArgs], {
		stdio: 'inherit',
		env,
	});
	if (trial.status !== LOCK_CONFLICT) {
		process.exit(trial.status === null ? 1 : trial.status);
	}

	const holder = readHolder(path);
	const ancestorFd = ancestorHoldingLock(path);
	const ancestorPid = (holder && isAncestorPid(holder.pid)) ? holder.pid : ancestorFd;
	if (ancestorPid) {
		const argv = holder && Array.isArray(holder.argv) ? holder.argv.join(' ') : '';
		console.error('witness lock is held by ancestor pid ' + ancestorPid + (argv ? ' (' + argv + ')' : '') + '; set RAPIER_WITNESS_LOCKED=1');
		process.exit(2);
	}

	const hbPid = holder && holder.pid != null ? holder.pid : '?';
	const hbSince = holder && holder.since ? holder.since : 'unknown';
	if (holder) {
		const argv = Array.isArray(holder.argv) ? holder.argv.join(' ') : '';
		console.error('witness lock held by pid ' + holder.pid + (holder.since ? ' since ' + holder.since : '') + (argv ? ': ' + argv : ''));
	} else {
		console.error('witness lock is held');
	}
	const waiter = spawn('flock', ['-E', String(LOCK_CONFLICT), path, ...nodeArgs], {
		stdio: 'inherit',
		env,
	});
	const beat = () => console.error('waiting for the witness lock held by pid ' + hbPid + ' since ' + hbSince);
	beat();
	const hb = setInterval(beat, LOCK_HEARTBEAT_MS);
	waiter.on('exit', (code) => {
		clearInterval(hb);
		process.exit(code === null ? 1 : code);
	});
	return 'waiting';
}

class PinRefusal extends Error {
	constructor(product, pin) {
		super("witness refuses to run: launched browser product is '" + product + "', pin is '" + pin + "' (tools/toolchain.json). Set RAPIER_WITNESS_ANY_BROWSER=1 to run anyway; every result will be marked unpinned.");
		this.product = product;
		this.pin = pin;
	}
}

function browserPinState(product) {
	const pin = pinnedBrowserProduct();
	if (product === pin) return {pin, unpinned: null};
	if (process.env.RAPIER_WITNESS_ANY_BROWSER === '1') return {pin, unpinned: '(unpinned browser: ' + product + ')'};
	throw new PinRefusal(product, pin);
}

async function runOne(chosen, opts) {
	const {keep, candidatePath, cpuRate = 1, shardIndex = null, shardsCount = 1, skipWipe = false, receiptName = 'witness.json'} = opts;
	const dir = join(ROOT, 'tools', 'witnesses');
	const shardId = shardIndex == null ? 0 : Number(shardIndex);
	const sharded = shardsCount > 1;
	const staticRel = sharded ? 'dist/witness/static/' + shardId : 'dist/witness/static';
	const profileName = sharded ? 'profile-' + shardId : 'profile';

	let serveRoot = ROOT, candidateHtmlPath = null, frozenDigest = null, frozenBytes = null;
	if (candidatePath) {
		const resolved = resolve(candidatePath);
		const isHtml = resolved.endsWith('.html');
		serveRoot = isHtml ? dirname(resolved) : resolved;
		candidateHtmlPath = isHtml ? resolved : join(serveRoot, 'rapier.html');
		if (!existsSync(candidateHtmlPath)) { console.error('--candidate: no rapier.html at ' + candidateHtmlPath); process.exit(2); }
		frozenBytes = await readFile(candidateHtmlPath);
		frozenDigest = await sha256(candidateHtmlPath);
		console.log(`candidate mode: serving ${candidateHtmlPath} read-only (${frozenBytes.length} bytes, sha256 ${frozenDigest.slice(0, 16)}...); refuses if this digest changes before the sweep ends`);
	} else if (!existsSync(join(ROOT, 'rapier.html'))) { console.error('rapier.html missing; run node tools/build.mjs first'); process.exit(2); }

	let violated = false;
	async function checkCandidateIntegrity() {
		if (!candidateHtmlPath || violated) return;
		let current;
		try { current = await sha256(candidateHtmlPath); } catch (e) { violated = true; console.error('candidate integrity: ' + candidateHtmlPath + ' could not be re-read: ' + e.message); return; }
		if (current !== frozenDigest) { violated = true; console.error(`candidate integrity VIOLATED: ${candidateHtmlPath} changed mid-sweep (froze ${frozenDigest.slice(0, 16)}..., now ${current.slice(0, 16)}...) -- refusing this run's receipt`); }
	}

	if (!skipWipe) { await rm(OUT, {recursive: true, force: true}); }
	await mkdir(OUT, {recursive: true});
	await mkdir(join(ROOT, staticRel), {recursive: true});
	const profile = join(OUT, profileName);
	const frozen = candidateHtmlPath
		? new Map([[resolve(serveRoot, 'rapier.html'), frozenBytes], [resolve(candidateHtmlPath), frozenBytes]])
		: new Map();
	const {server, origin} = await serve(serveRoot, frozen, candidatePath ? ROOT : null);
	if (candidateHtmlPath) {
		const served = Buffer.from(await (await fetch(origin + '/')).arrayBuffer());
		const {createHash} = await import('node:crypto');
		const servedDigest = createHash('sha256').update(served).digest('hex');
		if (servedDigest !== frozenDigest) {
			server.close();
			console.error('candidate mode REFUSED: the server answers / with ' + served.length + ' bytes (sha256 ' +
				servedDigest.slice(0, 16) + '...), not the candidate\'s ' + frozenBytes.length + ' bytes (sha256 ' +
				frozenDigest.slice(0, 16) + '...). Nothing was measured.');
			process.exit(2);
		}
	}
	const browser = await launch(profile);
	browser.cpuRate = cpuRate;
	console.log('CPU throttle: ' + cpuRate + 'x (applied before each page navigates)');
	let pinState;
	try {
		pinState = browserPinState(browser.browser);
	} catch (e) {
		if (e instanceof PinRefusal) {
			const exited = new Promise((r) => browser.proc.once('exit', r));
			browser.proc.kill('SIGKILL');
			await Promise.race([exited, sleep(2000)]);
			server.close();
			console.error(e.message);
			process.exit(2);
		}
		throw e;
	}
	const unpinSuffix = pinState.unpinned ? '  ' + pinState.unpinned : '';
	const results = [];
	let previousName = null;
	try {
		await resetOrigin(browser, origin);
		for (const file of chosen) {
			await checkCandidateIntegrity();
			if (violated) { results.push({name: basename(file, '.mjs'), verdict: 'error', detail: 'candidate integrity violated before this witness ran; sweep aborted', ms: 0, exceptions: [], ...(sharded ? {shard: shardId, previous: previousName} : {})}); previousName = basename(file, '.mjs'); continue; }
			const name = basename(file, '.mjs');
			const started = Date.now();
			const pages = [];
			const disposedContexts = new Set();
			let page = null;
			const issued = [];
			const mint = (verdict, detail) => { const token = Object.freeze({verdict, detail: String(detail ?? '')}); issued.push(token); return token; };
			const t = {
				pass: (detail = '') => mint('pass', detail),
				fail: (detail = '') => mint('fail', detail),
				inapplicable: (detail = '') => mint('inapplicable', detail),
				origin, url: origin + '/rapier.html', cpuRate,
				htmlPath: candidateHtmlPath || join(ROOT, 'rapier.html'),
				buildRoot: dirname(candidateHtmlPath || join(ROOT, 'rapier.html')),
				shard: shardId,
				staticRel,
				staticDir: join(ROOT, staticRel),
				open: async (hash = '', {file: htmlFile = 'rapier.html'} = {}) => { page = await openPage(browser, origin + '/' + htmlFile + hash); pages.push(page); return page; },
				sibling: async (parent, hash = '', {file: htmlFile = 'rapier.html'} = {}) => {
					if (!pages.includes(parent) || parent.closedTarget) throw new Error('sibling needs a live page from this witness');
					page = await openPage(browser, origin + '/' + htmlFile + hash, parent.browserContextId); pages.push(page); return page;
				},
				closePage: async target => {
					if (!pages.includes(target)) throw new Error('closePage needs a page from this witness');
					await browser.send('Target.closeTarget', {targetId: target.targetId}); target.closedTarget = true; await target.close();
				},
				closeContext: async target => {
					if (!pages.includes(target)) throw new Error('closeContext needs a page from this witness');
					const id = target.browserContextId;
					if (disposedContexts.has(id)) return;
					for (const sibling of pages.filter(p => p.browserContextId === id && !p.closedTarget)) {
						await browser.send('Target.closeTarget', {targetId: sibling.targetId});
						sibling.closedTarget = true; await sibling.close();
					}
					await browser.send('Target.disposeBrowserContext', {browserContextId: id});
					disposedContexts.add(id);
				},
				shot: (label) => page ? page.screenshot(name + '-' + label) : null,
			};
			let outcome;
			try {
				let timer;
				const importDeadline = performance.now() + WITNESS_TIMEOUT_MS;
				const loaded = await Promise.race([
					import(pathToFileURL(join(dir, file)).href + '?t=' + Date.now()).then((mod) => ({mod}), (thrown) => ({thrown})),
					new Promise((r) => { timer = setTimeout(() => r({stalled: true}), WITNESS_TIMEOUT_MS); }),
				]);
				clearTimeout(timer);
				if (loaded.stalled || performance.now() >= importDeadline) throw new Error(name + ': import exceeded ' + WITNESS_TIMEOUT_MS + ' ms');
				if (loaded.thrown) throw loaded.thrown;
				const mod = loaded.mod;
				if (typeof mod.default !== 'function') throw new Error('witness has no default export function');
				const asked = Number(mod.timeoutMs);
				const budget = WITNESS_TIMEOUT_SET ? WITNESS_TIMEOUT_MS
					: Math.max(WITNESS_TIMEOUT_MS, Number.isFinite(asked) && asked > 0 ? asked : 0);
				let hung = null;
				const raced = await Promise.race([
					Promise.resolve().then(() => mod.default(page, t)).catch((e) => ({verdict: 'error', detail: String(e && e.stack || e)})),
					new Promise((r) => {
						const begun = performance.now(), hard = WITNESS_TIMEOUT_SET ? budget : 4 * budget;
						const check = () => {
							const now = performance.now();
							if (now - begun >= hard) hung = name + ': body exceeded ' + hard + ' ms' + (WITNESS_TIMEOUT_SET ? '' : ' (four budgets) while still running');
							else if (now - begun >= budget && now - Math.max(begun, lastAnswer) >= STALL_MS) hung = name + ': body exceeded ' + budget + ' ms' + (pages.length ? ' and its pages then answered nothing for ' : ' before any page finished opening; no browser answer for ') + STALL_MS + ' ms';
							if (hung) r({verdict: 'timeout', detail: hung}); else timer = setTimeout(check, Math.min(5_000, hard - (now - begun)));
						};
						timer = setTimeout(check, Math.min(5_000, budget));
					}),
				]);
				clearTimeout(timer);
				if (hung) {
					outcome = {verdict: 'timeout', detail: hung};
				} else if (issued.includes(raced)) {
					outcome = issued.length === 1 ? {verdict: raced.verdict, detail: raced.detail} : {verdict: 'error', detail: 'witness issued ' + issued.length + ' verdicts: ' + issued.map((v) => v.verdict).join(', ')};
				} else if (raced && (raced.verdict === 'error' || raced.verdict === 'timeout')) {
					outcome = {verdict: raced.verdict, detail: raced.detail};
				} else {
					outcome = {verdict: 'missing', detail: 'witness returned without t.pass()/t.fail(): ' + JSON.stringify(raced)};
				}
			} catch (e) { outcome = {verdict: 'error', detail: String(e && e.stack || e)}; }
			const exceptions = pages.flatMap((p) => p.exceptions).slice(0, 5);
			if (outcome.verdict === 'pass' && exceptions.length) outcome = {verdict: 'fail', detail: 'page exception during a passing witness: ' + exceptions[0].split('\n')[0].slice(0, 200) + ' | ' + outcome.detail};
			await scrubPages(pages.filter(p => !p.closedTarget));
			for (const p of pages) {
				if (p.closedTarget) continue;
				try { if (outcome.verdict !== 'pass' && p === page) await withTimeout(p.screenshot(name + '-final'), 10_000, 'final screenshot'); } catch {}
				try { await p.close(); } catch {}
			}
			for (const browserContextId of new Set(pages.map(p => p.browserContextId).filter(id => !disposedContexts.has(id)))) try { await withTimeout(browser.send('Target.disposeBrowserContext', {browserContextId}), 5000, 'dispose context'); } catch {}

			await resetOrigin(browser, origin);
			if (lateRefusals.length) {
				const late = lateRefusals.splice(0).map((x) => x.split('\n').slice(0, 2).join(' @ ')).join(' | ');
				const [head, ...rest] = String(outcome.detail).split('\n');
				outcome = outcome.verdict === 'pass' ? {verdict: 'error', detail: 'a call the witness never awaited was refused after it returned: ' + late + ' | ' + outcome.detail}
					: {...outcome, detail: [head + ' | a call the witness never awaited was refused: ' + late, ...rest].join('\n')};
			}
			const extra = sharded ? {shard: shardId, previous: previousName} : {};
			results.push({name, ...outcome, ms: Date.now() - started, exceptions, ...extra});
			const mark = outcome.verdict === 'pass' ? 'PASS' : outcome.verdict.toUpperCase();
			const tag = sharded ? ('s' + shardId + ' ').padEnd(4) : '';
			console.log(`${tag}${mark.padEnd(7)} ${name.padEnd(36)} ${String(Date.now() - started).padStart(6)} ms  ${String(outcome.detail).split('\n')[0].slice(0, 160)}${unpinSuffix}`);
			if (exceptions.length) console.log('        page exceptions: ' + exceptions.map((x) => x.split('\n')[0].slice(0, 140)).join(' | '));
			previousName = name;
		}
		await checkCandidateIntegrity();
	} finally {
		const exited = new Promise((r) => browser.proc.once('exit', r));
		browser.proc.kill('SIGKILL'); await Promise.race([exited, sleep(5000)]); server.close();
		if (!keep) for (let i = 0; i < 5; i++) { try { await rm(profile, {recursive: true, force: true}); break; } catch { await sleep(200); } }
	}
	const toolchain = JSON.parse(await readFile(join(ROOT, 'tools', 'toolchain.json'), 'utf8'));
	const expectedChromium = {product: toolchain.chromium.product, protocol: toolchain.chromium.protocol};
	const toolchainCanonical = browser.browser === expectedChromium.product && browser.protocol === expectedChromium.protocol;
	const htmlPath = candidateHtmlPath || join(ROOT, 'rapier.html');
	const htmlBytes = frozenBytes || await readFile(htmlPath);
	const htmlDigest = frozenDigest || await sha256(htmlPath);
	const shardRecord = {
		count: shardsCount,
		lock: lockPath(),
		assignments: {[String(shardId)]: chosen.map((f) => basename(f, '.mjs'))},
		reports: {
			[String(shardId)]: {
				reported: true,
				browser: browser.browser,
				protocol: browser.protocol,
				origin,
				profile: profileName,
				htmlSha256: htmlDigest,
				media: {requested: PHONE_MEDIA, observations: browser.mediaObservations || []},
				ran: results.map((r) => r.name),
			},
		},
	};
	const summary = {
		ranAt: new Date().toISOString(),
		html: {path: htmlPath, bytes: htmlBytes.length, sha256: htmlDigest},
		candidate: candidateHtmlPath ? {path: candidateHtmlPath, verifiedUnchanged: !violated} : null,
		browser: browser.browser, protocol: browser.protocol, viewport: VIEWPORT, cpuRate, node: process.version,
		media: {requested: PHONE_MEDIA, observations: browser.mediaObservations || []},
		toolchain: {canonicalBrowser: toolchainCanonical, expected: expectedChromium, actual: {product: browser.browser, protocol: browser.protocol, argv: browser.proc.spawnargs}},
		shards: shardRecord,
		results,
	};
	if (pinState.unpinned) {
		summary.unpinned = pinState.unpinned;
		for (const r of results) r.unpinned = pinState.unpinned;
	}
	await writeFile(join(OUT, receiptName), JSON.stringify(summary, null, 1));
	const bad = results.filter((r) => r.verdict !== 'pass' && r.verdict !== 'inapplicable');
	const inapplicable = results.filter((r) => r.verdict === 'inapplicable');
	console.log(`\n${results.length - bad.length - inapplicable.length}/${results.length} passed${inapplicable.length ? `, ${inapplicable.length} inapplicable` : ''}${bad.length ? '; not passing: ' + bad.map((r) => r.name + '=' + r.verdict).join(', ') : ''}${pinState.unpinned ? '  ' + pinState.unpinned : ''}`);
	if (violated) console.error('\ncandidate integrity was violated during this sweep; its receipt must not be trusted regardless of any pass count above');
	return {summary, bad, violated, exitCode: bad.length || violated ? 1 : 0};
}

async function runParentSharded(chosen, opts) {
	const n = opts.shards;
	const names = chosen.map((f) => basename(f, '.mjs'));
	const timings = loadTimings();
	const assignments = assignShards(names, n, {timings, shuffleSeed: opts.shuffleSeed});
	if (!opts.skipWipe) await rm(OUT, {recursive: true, force: true});
	await mkdir(OUT, {recursive: true});
	if (opts.shuffleSeed != null && opts.shuffleSeed !== '') console.log('shuffle seed ' + opts.shuffleSeed);
	console.log('shards ' + n + ': ' + assignments.map((list, i) => 's' + i + '=' + list.length).join(' '));
	for (let i = 0; i < n; i++) {
		if (assignments[i].length) console.log('  s' + i + ' first: ' + assignments[i].slice(0, 6).join(', ') + (assignments[i].length > 6 ? ', …' : ''));
	}

	const children = [];
	for (let i = 0; i < n; i++) {
		if (!assignments[i].length) {
			const empty = {
				ranAt: new Date().toISOString(),
				html: null, candidate: null, browser: null, protocol: null, cpuRate: opts.cpuRate || 1, results: [],
				shards: {count: n, assignments: {[String(i)]: []}, reports: {[String(i)]: {reported: true, browser: null, protocol: null, origin: null, profile: null, htmlSha256: null, ran: []}}},
			};
			await writeFile(join(OUT, 'shard-' + i + '.json'), JSON.stringify(empty, null, 1));
			continue;
		}
		const args = [resolve(ROOT, 'tools/witness.mjs')];
		if (opts.keep) args.push('--keep');
		if (opts.candidatePath) args.push('--candidate', opts.candidatePath);
		args.push('--shards', String(n), '--cpu', String(opts.cpuRate || 1));
		args.push(...assignments[i].map((name) => name + '.mjs'));
		const child = spawn(process.execPath, args, {
			stdio: 'inherit',
			cwd: ROOT,
			env: {
				...process.env,
				RAPIER_WITNESS_LOCKED: '1',
				RAPIER_WITNESS_LOCK: lockPath(),
				RAPIER_WITNESS_SHARD_INDEX: String(i),
			},
		});
		children.push({i, child, names: assignments[i], done: new Promise((ok) => child.on('exit', (code, signal) => ok({code, signal})))});
	}
	const exits = await Promise.all(children.map(async (c) => ({i: c.i, names: c.names, ...(await c.done)})));

	const results = [];
	const reports = {};
	const assignmentMap = {};
	for (let i = 0; i < n; i++) assignmentMap[String(i)] = assignments[i];
	let html = null, candidate = null, browser = null, protocol = null, toolchain = null, violated = false, unpinned = null;
	for (let i = 0; i < n; i++) {
		const path = join(OUT, 'shard-' + i + '.json');
		if (!existsSync(path)) {
			reports[String(i)] = {reported: false};
			for (const name of assignments[i]) {
				results.push({name, verdict: 'error', detail: 'shard ' + i + ' never reported', ms: 0, exceptions: [], shard: i, previous: null});
			}
			continue;
		}
		const part = JSON.parse(await readFile(path, 'utf8'));
		const own = (part.shards && part.shards.reports && part.shards.reports[String(i)]) || {};
		reports[String(i)] = {
			reported: own.reported !== false,
			browser: part.browser || own.browser || null,
			protocol: part.protocol || own.protocol || null,
			origin: own.origin || null,
			profile: own.profile || ('profile-' + i),
			media: part.media || own.media || null,
			htmlSha256: (part.html && part.html.sha256) || own.htmlSha256 || null,
			ran: (part.results || []).map((r) => r.name),
		};
		if (part.html && !html) html = part.html;
		if (part.candidate && !candidate) candidate = part.candidate;
		if (part.browser && !browser) browser = part.browser;
		if (part.protocol && !protocol) protocol = part.protocol;
		if (part.toolchain && !toolchain) toolchain = part.toolchain;
		if (part.unpinned && !unpinned) unpinned = part.unpinned;
		if (part.candidate && part.candidate.verifiedUnchanged === false) violated = true;
		for (const row of part.results || []) results.push(row.shard == null ? {...row, shard: i} : row);
	}
	results.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

	const digests = Object.values(reports).map((r) => r && r.htmlSha256).filter(Boolean);
	if (new Set(digests).size > 1) violated = true;

	if (toolchain && reports) {
		const allCanonical = Object.values(reports).every((r) => !r.browser || (toolchain.expected && r.browser === toolchain.expected.product && r.protocol === toolchain.expected.protocol));
		toolchain = {...toolchain, canonicalBrowser: allCanonical};
	}

	const summary = {
		ranAt: new Date().toISOString(),
		html: html || {path: join(ROOT, 'rapier.html'), bytes: 0, sha256: ''},
		candidate: candidate,
		browser, protocol, viewport: VIEWPORT, cpuRate: opts.cpuRate || 1, node: process.version,
		media: {requested: PHONE_MEDIA, observations: Object.values(reports).flatMap(r => r.media?.observations || [])},
		toolchain,
		shards: {count: n, lock: lockPath(), assignments: assignmentMap, reports},
		results,
	};
	if (unpinned) {
		summary.unpinned = unpinned;
		for (const r of results) if (!r.unpinned) r.unpinned = unpinned;
	}
	await writeFile(join(OUT, 'witness.json'), JSON.stringify(summary, null, 1));
	const bad = results.filter((r) => r.verdict !== 'pass' && r.verdict !== 'inapplicable');
	const inapplicable = results.filter((r) => r.verdict === 'inapplicable');
	const silent = exits.filter((e) => e.code !== 0 && e.code !== 1);
	console.log(`\nsharded ${results.length - bad.length - inapplicable.length}/${results.length} passed${inapplicable.length ? `, ${inapplicable.length} inapplicable` : ''}${bad.length ? '; not passing: ' + bad.map((r) => r.name + '=' + r.verdict).join(', ') : ''}${unpinned ? '  ' + unpinned : ''}`);
	if (violated) console.error('\ncandidate integrity was violated during this sweep; its receipt must not be trusted regardless of any pass count above');
	const childFailed = exits.some((e) => e.code && e.code !== 0) || silent.length || Object.values(reports).some((r) => r.reported === false);
	return {summary, bad, violated, exitCode: bad.length || violated || childFailed ? 1 : 0};
}

async function runCensus(chosen, opts) {
	const n = opts.shards > 1 ? opts.shards : DEFAULT_SHARDS;
	const base = opts.shuffleSeed != null && opts.shuffleSeed !== '' ? Number(opts.shuffleSeed) >>> 0 : (Date.now() ^ process.pid) >>> 0;
	console.log('flake census: 3 sharded (N=' + n + ') shuffled runs + 1 unsharded manifest-order run');
	console.log('census base seed ' + base);
	const censusDir = join(ROOT, 'dist', 'witness-census');
	await rm(censusDir, {recursive: true, force: true});
	await mkdir(censusDir, {recursive: true});
	const runs = [];
	for (let i = 0; i < 3; i++) {
		const seed = (base + Math.imul(i + 1, 0x9e3779b9)) >>> 0;
		console.log('\n======== census ' + (i + 1) + '/3 sharded seed=' + seed + ' shards=' + n + ' ========');
		const r = await runSweep({...opts, chosen, census: false, shards: n, shuffleSeed: seed, skipWipe: false, keep: true});
		const receiptPath = join(censusDir, 'run-' + (i + 1) + '.json');
		if (existsSync(join(OUT, 'witness.json'))) await cp(join(OUT, 'witness.json'), receiptPath);
		const summary = existsSync(receiptPath) ? JSON.parse(await readFile(receiptPath, 'utf8')) : r.summary;
		runs.push({label: 'sharded-' + (i + 1), seed, shards: n, summary, exitCode: r.exitCode});
	}
	console.log('\n======== census 4/4 unsharded manifest order ========');
	const u = await runSweep({...opts, chosen, census: false, shards: 1, shuffleSeed: null, skipWipe: false, keep: true});
	const unshardedPath = join(censusDir, 'run-4-unsharded.json');
	if (existsSync(join(OUT, 'witness.json'))) await cp(join(OUT, 'witness.json'), unshardedPath);
	const unsharded = existsSync(unshardedPath) ? JSON.parse(await readFile(unshardedPath, 'utf8')) : u.summary;
	runs.push({label: 'unsharded-manifest', seed: null, shards: 1, summary: unsharded, exitCode: u.exitCode});

	const names = new Set();
	for (const run of runs) for (const row of (run.summary && run.summary.results) || []) names.add(row.name);
	const varying = [];
	for (const name of [...names].sort()) {
		const rows = runs.map((run) => {
			const list = (run.summary && run.summary.results) || [];
			const idx = list.findIndex((r) => r.name === name);
			const row = idx >= 0 ? list[idx] : null;
			let previous = row && row.previous != null ? row.previous : null;
			if (previous == null && run.shards === 1 && idx > 0) previous = list[idx - 1].name;
			return {
				run: run.label,
				seed: run.seed,
				shards: run.shards,
				verdict: row ? row.verdict : 'absent',
				detail: row ? String(row.detail || '').split('\n')[0].slice(0, 240) : '',
				shard: row && row.shard != null ? row.shard : (run.shards === 1 ? 0 : null),
				previous,
			};
		});
		const unique = new Set(rows.map((r) => r.verdict));
		if (unique.size > 1) varying.push({name, rows});
	}
	const census = {
		ranAt: new Date().toISOString(),
		baseSeed: base,
		shards: n,
		runs: runs.map((r) => ({label: r.label, seed: r.seed, shards: r.shards, exitCode: r.exitCode, passed: ((r.summary && r.summary.results) || []).filter((x) => x.verdict === 'pass').length, total: ((r.summary && r.summary.results) || []).length})),
		varying,
	};
	await writeFile(join(censusDir, 'census.json'), JSON.stringify(census, null, 2) + '\n');
	await mkdir(OUT, {recursive: true});
	await writeFile(join(OUT, 'census.json'), JSON.stringify(census, null, 2) + '\n');
	console.log('\n======== flake census ========');
	console.log('base seed ' + base + '; shards ' + n);
	if (!varying.length) console.log('no witness changed verdict across the four runs');
	else {
		console.log(varying.length + ' witness(es) changed verdict:');
		for (const v of varying) {
			console.log('  ' + v.name);
			for (const row of v.rows) {
				if (row.verdict === 'pass' && v.rows.every((r) => r.verdict === 'pass' || r.verdict === 'inapplicable')) continue;
				console.log('    ' + row.run + ' seed=' + row.seed + ' shard=' + row.shard + ' previous=' + row.previous + ' ' + row.verdict + (row.verdict === 'pass' ? '' : '  ' + row.detail));
			}
		}
	}
	return {summary: census, exitCode: varying.length ? 1 : 0};
}

async function runSweep(opts) {
	const chosen = opts.chosen || chooseFiles(opts.names || []);
	const shardIndexEnv = process.env.RAPIER_WITNESS_SHARD_INDEX;
	const isChild = shardIndexEnv != null && shardIndexEnv !== '';
	if (opts.shards > 1 && !isChild) return runParentSharded(chosen, opts);
	const shardIndex = isChild ? Number(shardIndexEnv) : null;
	const receiptName = isChild ? 'shard-' + shardIndex + '.json' : 'witness.json';
	return runOne(chosen, {
		keep: opts.keep,
		cpuRate: opts.cpuRate || 1,
		candidatePath: opts.candidatePath,
		shardIndex,
		shardsCount: opts.shards,
		skipWipe: isChild || opts.skipWipe,
		receiptName,
	});
}

function parseArgs(argv) {
	const KNOWN_FLAGS = new Set(['--keep', '--census']);
	const KNOWN_VALUE_FLAGS = new Set(['--candidate', '--shards', '--shuffle-seed', '--cpu']);
	let candidatePath = null, shards = 1, census = false, shuffleSeed = null, cpuRate = 1;
	const names = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (KNOWN_VALUE_FLAGS.has(a)) {
			const v = argv[++i];
			if (v == null || v.startsWith('--')) { console.error(a + ' requires a value'); process.exit(2); }
			if (a === '--candidate') candidatePath = v;
			else if (a === '--cpu') {
				cpuRate = Number(v);
				if (!Number.isFinite(cpuRate) || cpuRate < 1) { console.error('--cpu requires a finite rate >= 1'); process.exit(2); }
			}
			else if (a === '--shards') {
				shards = Number(v);
				if (!Number.isInteger(shards) || shards < 1) { console.error('--shards requires a positive integer'); process.exit(2); }
			} else if (a === '--shuffle-seed') shuffleSeed = v;
			continue;
		}
		if (a === '--census') { census = true; continue; }
		if (a.startsWith('--') && !KNOWN_FLAGS.has(a)) { console.error('unknown option ' + a + ' (known: ' + [...KNOWN_FLAGS, ...KNOWN_VALUE_FLAGS].join(' ') + ')'); process.exit(2); }
		if (!a.startsWith('--')) names.push(a);
	}
	return {keep: argv.includes('--keep'), candidatePath, cpuRate, shards, census, shuffleSeed, names};
}

export {launch, openPage, serve};
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const lockState = acquireHarnessLock();
	if (lockState !== 'waiting') {
		const opts = parseArgs(process.argv.slice(2));
		const go = opts.census ? runCensus(chooseFiles(opts.names), opts) : runSweep(opts);
		go.then((r) => process.exit(r.exitCode)).catch((e) => { console.error(e); process.exit(2); });
	}
}
