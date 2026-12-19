import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {declarations} from './check-satellite-support.mjs';
import {chromePath} from './witness.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolveChromiumBinary() {
	if (process.env.RAPIER_CHROME && existsSync(process.env.RAPIER_CHROME)) return process.env.RAPIER_CHROME;
	if (existsSync('/usr/lib/chromium/chromium')) return '/usr/lib/chromium/chromium';
	return chromePath();
}

async function evalInChromium(html, expression) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-draw-notice-'));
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
		const tree = await send('Page.getFrameTree', {}, sessionId);
		await send('Page.setDocumentContent', {frameId: tree.frameTree.frame.id, html}, sessionId);
		const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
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

test('a Draw diagram route error notice shows only one while Draw is open and is gone once Draw closes', {timeout: 30_000}, async () => {
	const engineSrc = readFileSync(join(repoRoot, 'editor/engine.js'), 'utf8');
	const drawSrc = readFileSync(join(repoRoot, 'draw/draw.js'), 'utf8');
	const extracted = [
		declarations(engineSrc, ['_rapierNoticeSwipe', '_rapierShowWaitingOffer', '_rapierMountToast', 'renderToast']),
		declarations(drawSrc, ['_rapierDrawRenderShapes', '_rapierDrawToastHome']),
	].join('\n');

	const html = '<!doctype html><html><body><div id="toast-root" class="toast-container"></div><div id="rapier-draw-surface" hidden></div></body></html>';

	const facts = await evalInChromium(html, `(() => {
		let _rapierNotesPart = {state: {open: false, opening: false}};
		let _rapierDrawState = {
			open: false,
			surface: document.getElementById('rapier-draw-surface'),
			svg: document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
			recipe: {shapes: []},
			gesture: null,
			renderEdit: null,
		};
		const _rapierNow = () => performance.now();
		const _rapierTransientModel = () => ({
			life: {
				createTransient: ({id, durationMs, action}) => ({id, phase: 'open', visibility: 'visible', remainingMs: durationMs, paused: false, action}),
				stepTransient: (state, evt) => ({state: {...state, phase: evt.type === 'dismiss' || evt.type === 'tick' ? 'closed' : state.phase}}),
			},
		});
		const _rapierNoticeExit = (el, _dir, done) => done();
		const _rapierScheduleToastLift = () => {};
		const _rapierModalFocusables = () => [];
		const srAnnounce = () => {};
		const showToast = (msg, type, action) => renderToast(msg, type, action);
		let shouldBlockRoute = false;
		const _rapierDrawLeanInkReset = () => {};
		const _rapierDrawPatchShapeNodes = () => {};
		const _rapierDrawAdoptShapeNodes = () => {
			if (shouldBlockRoute) {
				shouldBlockRoute = false;
				throw Object.assign(new RangeError('There is no clear route between these endpoints'), {code: 'drawing_route_blocked'});
			}
		};
		const _rapierDrawEndGesture = () => {};
		const _rapierDrawRestoreRecipe = s => s;
		const _rapierDrawSetSelection = () => {};
		const _rapierDrawLiquidSync = () => {};
		const _rapierDrawCopierSync = () => {};
		globalThis.RapierDrawRefraction = {hasRefraction: () => false};

		${extracted}

		const root = document.getElementById('toast-root');
		const surface = _rapierDrawState.surface;

		surface.hidden = false;
		document.body.classList.add('rapier-draw-open');
		_rapierDrawState.open = true;
		_rapierDrawToastHome(true);

		const countsDuringDraw = [];
		for (let i = 0; i < 3; i++) {
			_rapierDrawState.gesture = {before: {shapes: []}};
			shouldBlockRoute = true;
			_rapierDrawRenderShapes();
			countsDuringDraw.push(root.querySelectorAll('.toast').length);
		}
		const whileOpenTexts = [...root.querySelectorAll('.toast .toast__msg')].map(n => n.textContent);
		const whileOpenViews = [...root.querySelectorAll('.toast')].map(n => n.dataset.noticeView);
		const rootParentWhileOpen = root.parentElement?.id || '';

		surface.hidden = true;
		document.body.classList.remove('rapier-draw-open');
		_rapierDrawState.open = false;
		_rapierDrawToastHome(false);

		const countAfterClose = root.querySelectorAll('.toast').length;
		const rootParentAfterClose = root.parentElement?.tagName || '';

		surface.hidden = false;
		document.body.classList.add('rapier-draw-open');
		_rapierDrawState.open = true;
		_rapierDrawToastHome(true);
		showToast('Save failed', 'error', {outlive: 'save-failed'});
		surface.hidden = true;
		document.body.classList.remove('rapier-draw-open');
		_rapierDrawState.open = false;
		_rapierDrawToastHome(false);
		const saveFailedKept = [...root.querySelectorAll('.toast .toast__msg')].map(n => n.textContent);

		return {
			countsDuringDraw,
			whileOpenTexts,
			whileOpenViews,
			rootParentWhileOpen,
			countAfterClose,
			rootParentAfterClose,
			saveFailedKept,
		};
	})()`);

	assert.deepEqual(facts.countsDuringDraw, [1, 1, 1]);
	assert.deepEqual(facts.whileOpenTexts, ['That move blocks a connector.']);
	assert.equal(facts.rootParentWhileOpen, 'rapier-draw-surface');
	assert.deepEqual(facts.whileOpenViews, ['draw']);
	assert.equal(facts.countAfterClose, 0);
	assert.equal(facts.rootParentAfterClose, 'BODY');
	assert.deepEqual(facts.saveFailedKept, ['Save failed']);
});
