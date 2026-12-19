// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, readFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {declarations} from './check-satellite-support.mjs';
import {stubRuntime, realBudgetBinding, rpc, doorReceipt, operationId} from './witnesses/_hosted-lib.mjs';
import {openProviderDoubles} from './sync-journey-tail.mjs';
import {fixture as makeFixture, publicFixtures, SITE} from './live/fixtures.mjs';
import {handleMcp} from '../mcp/worker.mjs';

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
};

const builtHtml = readFileSync(join(REPO_DIR, 'rapier.html'), 'utf8');
const extractedCss = [...builtHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
const notesHelpers = declarations(readFileSync(join(REPO_DIR, 'notes/notes.js'), 'utf8'), [
	'_rapierNotesSave', '_rapierNotesTake', '_rapierNotesDocumentBound', '_rapierNotesCopyIndex', '_rapierNotesIsLocked', '_rapierNotesLock',
]);
const syncUiSource = readFileSync(join(REPO_DIR, 'notes/sync-ui.js'), 'utf8');

function buildJourneyHtml() {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rapier Notes 390x844 Journey</title>
<style>${extractedCss}</style>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; }
  button, .notes-sync-switch, [data-sync-key] { border-radius: 0 !important; }
  #note-view { white-space: pre-wrap; padding: 12px; border: 1px solid #ccc; margin: 8px; }
</style>
</head>
<body>
<main id="app">
  <article id="note-view" aria-label="Current note"></article>
  <div id="notes-sync-overlay" class="notes-sync-overlay">
    <div class="notes-sync-body"></div>
    <button type="button" class="notes-sync-close">Close</button>
  </div>
</main>
<script type="module">
import {createFolder} from '/notes/folder.mjs';
import {emptyIndex, serializeIndex} from '/notes/model.mjs';
import * as Api from '/notes/sync-api.mjs';
import * as Integrity from '/notes/integrity.mjs';
import {listProviders} from '/notes/cloud-providers.mjs';
import {providerAvailability} from '/notes/sync-provider-session.mjs';

const publicFixtures = ${JSON.stringify(publicFixtures)};
const te = new TextEncoder(), td = new TextDecoder('utf-8');
const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
const bytes = {
  read: async key => data.get(key)?.slice() ?? null,
  list: async (prefix = '') => [...data.keys()].filter(n => prefix ? n.startsWith(prefix + '/') && !n.slice(prefix.length + 1).includes('/') : !n.includes('/')).map(n => prefix ? n.slice(prefix.length + 1) : n),
  write: async (key, value) => { data.set(key, new Uint8Array(value).slice()); },
  remove: async key => { data.delete(key); },
};
const folder = createFolder({store: bytes, shared: false, namespace: () => 'journey-390x844'});

const devices = new Map();
const memDevice = () => {
  let record = null;
  return {
    async update(fn) { const next = fn(structuredClone(record)); if (next !== undefined) record = structuredClone(next); return structuredClone(record); },
    inspect() { return structuredClone(record); },
  };
};
const listed = listProviders(publicFixtures);

globalThis.openDialog = () => {};
globalThis.closeDialog = () => {};
globalThis.renderSettings = () => {};
globalThis.showToast = () => {};
globalThis._rapierProgressOver = () => ({open: () => ({set() {}, end() {}}), release() {}});
globalThis.RapierStorage = {scope: '/journey'};
globalThis.RapierProducts = {WEB_FREE_SYNC: Object.freeze(['cloudflare'])};
globalThis.RapierPlatform = {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}, host: {}};
globalThis._rapierFeatureAllowed = () => true;
globalThis._rapierRequireFeature = () => true;
globalThis._rapierBootFactsPublished = Promise.resolve();
globalThis._rapierBootPathAndQuery = () => '/notes';
globalThis.rapier = {identity: {authority: 'doc', epoch: 1}, document: {filename: 'Field Note.md'}};
globalThis._rapierNotesReady = async () => {};
globalThis._rapierNotesRemindSync = () => {};
globalThis._rapierNotesAskPersistenceOnce = () => {};
globalThis._rapierNotesSyncBoxWear = () => {};
globalThis._rapierNotesPending = {known: () => null};
globalThis._rapierMutationStamp = () => ({});
globalThis._rapierMutationStampIsCurrent = () => true;
globalThis._rapierNotesStorageKind = async () => 'persistent';
globalThis._rapierIsDirty = () => false;
globalThis._rapierNotesHasStore = () => true;
globalThis._rapierNotesEditor = async () => false;
globalThis._rapierNotesLoad = async () => {};
globalThis.RapierNotesIntegrity = Integrity;
globalThis.RapierNotesSyncSession = {
  ...Api,
  WEB_SYNC_PRO: true,
  OTHER_SYNC: publicFixtures,
  OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
  syncAvailability: env => Api.syncAvailability(env, publicFixtures.cloudflare),
  providerGate: (id, env) => providerAvailability(id, {environment: env, registration: publicFixtures[id], listed}),
  createDeviceStorage: ({scope}) => { if (!devices.has(scope)) devices.set(scope, memDevice()); return devices.get(scope); },
  createPlainRelay: () => window.fetch.bind(window),
  createPlainKeySession: opts => (globalThis.__journeyKeySession = Api.createPlainKeySession(opts)),
  createProviderSession: opts => Api.createProviderSession({...opts, config: publicFixtures.cloudflare, registrations: publicFixtures, listed}),
};

globalThis._rapierNotes = {
  current: 'Field Note.md',
  currentProof: null,
  index: {notes: {}, sections: []},
  texts: new Map(),
  attempted: new Map(),
  attemptedLedger: new Map(),
  captured: new Set(),
  selected: new Set(),
  thumbQueue: [],
  locking: false,
};
globalThis._rapierNotesStore = {folder, bytes, kind: async () => 'persistent', settle: async () => {}};
globalThis._rapierNotesRenderCurrent = async () => {
  const raw = await bytes.read('Field Note.md');
  const txt = raw ? td.decode(raw) : '';
  document.getElementById('note-view').textContent = txt;
  return txt;
};
globalThis._rapierNotesFolderChanged = async () => {
  await globalThis._rapierNotesRenderCurrent();
};
globalThis._rapierNotesFlush = async () => {};
globalThis._rapierNotesHandoffs = () => [];
globalThis._rapierNotesToast = () => {};

const overlay = document.getElementById('notes-sync-overlay');
globalThis._rapierNotesSyncOverlay = () => overlay;

const installUi = new Function(${JSON.stringify(notesHelpers + '\n' + syncUiSource + '\nreturn _rapierNotesSyncUi;')});
globalThis._rapierNotesSyncUi = installUi();
globalThis.__journeyReady = true;
</script>
</body>
</html>`;
}

async function callDoor(env, name, args = {}) {
	const body = await rpc(env, 'tools/call', {name, arguments: {operation_id: operationId(), ...args}});
	assert.equal(body.error, undefined, `${name}: ${JSON.stringify(body.error)}`);
	return doorReceipt(body.result);
}

async function openCdpSession(interceptRequest) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-door-journey-'));
	const proc = spawn(['/usr/bin/chromium', '/opt/pw-browsers/chromium', '/opt/pw-browsers/chrome-for-testing-155.0.8059.39/chrome-linux64/chrome'].find(path => existsSync(path)), [
		'--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
		'--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
		`--user-data-dir=${profile}`, 'about:blank',
	], {stdio: ['ignore', 'ignore', 'pipe'], detached: true});

	const wsUrl = await new Promise((resolveWs, rejectWs) => {
		let stderr = '';
		const timer = setTimeout(() => rejectWs(new Error('Chromium DevTools timeout: ' + stderr)), 8000);
		proc.stderr.on('data', chunk => {
			stderr += chunk.toString();
			const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
			if (m) { clearTimeout(timer); resolveWs(m[1]); }
		});
		proc.once('exit', code => { clearTimeout(timer); rejectWs(new Error('Chromium exited ' + code)); });
	});

	const baseHttp = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
	const targets = await (await fetch(baseHttp + '/json/list')).json();
	const pageTarget = targets.find(t => t.type === 'page') || (await (await fetch(baseHttp + '/json/new?about:blank', {method: 'PUT'})).json());
	const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
	await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

	let nextId = 1;
	const pending = new Map();
	ws.onmessage = async event => {
		const msg = JSON.parse(String(event.data));
		if (msg.id && pending.has(msg.id)) {
			const {res, rej} = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
			return;
		}
		if (msg.method === 'Fetch.requestPaused') {
			const p = msg.params;
			try {
				const handled = await interceptRequest(p.request);
				if (!handled) {
					await send('Fetch.continueRequest', {requestId: p.requestId});
				} else {
					const responseHeaders = [];
					handled.headers.forEach((value, name) => responseHeaders.push({name, value}));
					const buf = Buffer.from(await handled.arrayBuffer());
					await send('Fetch.fulfillRequest', {
						requestId: p.requestId,
						responseCode: handled.status,
						responseHeaders,
						body: buf.toString('base64'),
					});
				}
			} catch {
				try { await send('Fetch.failRequest', {requestId: p.requestId, errorReason: 'Failed'}); } catch {}
			}
		}
	};

	function send(method, params = {}) {
		const id = nextId++;
		ws.send(JSON.stringify({id, method, params}));
		return new Promise((res, rej) => pending.set(id, {res, rej}));
	}

	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
	await send('Fetch.enable', {patterns: [{urlPattern: 'https://*'}]});

	async function evaluate(expression) {
		const out = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
		if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
		return out.result?.value;
	}

	async function waitFor(fnExpr, timeoutMs = 6000) {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const val = await evaluate(fnExpr);
			if (val) return val;
			await new Promise(r => setTimeout(r, 60));
		}
		throw new Error('Timed out waiting for: ' + fnExpr);
	}

	async function close() {
		try { ws.close(); } catch {}
		try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
		await new Promise(r => proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once('exit', r));
		rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
	}

	return {send, evaluate, waitFor, close};
}

test('390x844 browser journey: grant from Notes Sync sheet, edit through Door MCP, synced note shows agent edit', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	const wrapRemote = async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		const headers = new Headers(req.headers);
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
		return doubles.fetch(new Request(req.url, {method: req.method, headers, body}));
	};

	const doorEnv = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding(), ALLOW_UNMETERED_CREATE: 'true'});
	doorEnv.NOTES_FETCH = wrapRemote;
	doorEnv.ALLOWED_ORIGINS = SITE;

	const journeyHtml = buildJourneyHtml();
	const cdp = await openCdpSession(async req => {
		const parsed = new URL(req.url);
		if (parsed.origin === SITE) {
			if (parsed.pathname === '/notes-journey.html') {
				return new Response(journeyHtml, {status: 200, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
			}
			const file = resolve(REPO_DIR, parsed.pathname.replace(/^\/+/, ''));
			if (!file.startsWith(REPO_DIR) || !existsSync(file)) return new Response('Not found', {status: 404});
			return new Response(readFileSync(file), {status: 200, headers: {'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'}});
		}
		const headers = new Headers(req.headers || {});
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = req.postData ? Buffer.from(req.postData, 'utf8') : undefined;
		const webReq = new Request(req.url, {method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body});
		if (req.url.startsWith('https://mcp.rapier.website/')) return handleMcp(webReq, doorEnv);
		return wrapRemote(webReq);
	});

	t.after(async () => {
		await cdp.close();
		await doubles.close();
	});

	await cdp.send('Page.navigate', {url: `${SITE}/notes-journey.html`});
	await cdp.waitFor(`Boolean(globalThis.__journeyReady && window.innerWidth === 390 && window.innerHeight === 844)`);

	await cdp.evaluate(`(async () => {
		await globalThis._rapierNotesStore.folder.create('# Field Note\\n\\nWritten on phone at 390x844.\\n', 'Field Note.md');
		await globalThis._rapierNotesRenderCurrent();
		globalThis._rapierNotesSyncUi.open({others: true});
		return true;
	})()`);

	await cdp.waitFor(`Boolean(document.querySelector('[data-sync-key="plain-key:webdav"]'))`);
	await cdp.evaluate(`(() => { document.querySelector('[data-sync-key="plain-key:webdav"]').click(); return true; })()`);
	await cdp.waitFor(`Boolean(globalThis.__journeyKeySession)`);

	await cdp.evaluate(`(async () => {
		await globalThis.__journeyKeySession.connect({
			provider: 'webdav',
			place: ${JSON.stringify(facts.place)},
			settings: ${JSON.stringify(doubles.testFields)},
			remember: true,
		});
		await globalThis._rapierNotesSyncUi.syncNow();
		globalThis._rapierNotesSyncUi.open({others: true});
		return true;
	})()`);

	await cdp.evaluate(`(() => {
		const btn = document.querySelector('[data-sync-key="plain-key:webdav"]');
		if (btn) btn.click();
		return true;
	})()`);

	const beforeGrantUi = await cdp.waitFor(`(() => {
		const sw = document.querySelector('[data-sync-key="door-grant"]');
		if (!sw) return null;
		return {line: !!document.querySelector('[data-sync-door-state]'), radius: getComputedStyle(sw).borderRadius};
	})()`);
	assert.equal(beforeGrantUi.line, false);
	assert.equal(beforeGrantUi.radius, '0px');

	await cdp.evaluate(`(() => {
		document.querySelector('[data-sync-key="door-grant"]').click();
		return true;
	})()`);

	const onStateText = await cdp.waitFor(`(() => {
		const line = document.querySelector('[data-sync-door-state="on"]');
		return line ? line.textContent : null;
	})()`);
	const codeMatch = /pair code ([A-HJ-NP-Z]{4})\./i.exec(onStateText);
	assert.ok(codeMatch, 'Sync sheet displays 4-letter pair code: ' + onStateText);
	const pairCode = codeMatch[1].toUpperCase();

	const doc = (await callDoor(doorEnv, 'open', {text: '# Agent Scratch\n'})).document;
	const paired = await callDoor(doorEnv, 'show', {document: doc, target: 'pair', code: pairCode});
	assert.equal(paired.outcome, 'paired');

	const readNote = await callDoor(doorEnv, 'read', {document: doc, note: '[[Field Note]]'});
	assert.equal(readNote.found, true);
	assert.ok(readNote.text.includes('Written on phone at 390x844.'));

	const edited = await callDoor(doorEnv, 'edit', {
		document: doc,
		note: readNote.note_ref,
		revision: readNote.revision,
		changes: [{after: 'Written on phone at 390x844.\n', insert: '\nAgent update through the Door.\n'}],
	});
	assert.equal(edited.applied, true);

	await cdp.evaluate(`(async () => {
		await globalThis._rapierNotesSyncUi.syncNow();
		await globalThis._rapierNotesRenderCurrent();
		return true;
	})()`);

	const visibleNote = await cdp.waitFor(`(() => {
		const txt = document.getElementById('note-view').textContent || '';
		return txt.includes('Agent update through the Door.') ? txt : null;
	})()`);
	assert.ok(visibleNote.includes('Written on phone at 390x844.'));
	assert.ok(visibleNote.includes('Agent update through the Door.'));
});
