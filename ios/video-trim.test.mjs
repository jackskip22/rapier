// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CARRIED_JXL_MODULES, stageJpegxlApp } from './stage-jxl.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function makeMockDocument() {
	class MockClassList {
		constructor(el) {
			this._el = el;
			this._set = new Set();
		}
		_sync(raw) {
			this._set = new Set(String(raw || '').split(/\s+/).filter(Boolean));
		}
		add(...names) {
			for (const n of names) if (n) this._set.add(n);
		}
		remove(...names) {
			for (const n of names) this._set.delete(n);
		}
		contains(name) {
			return this._set.has(name);
		}
	}

	class MockElement {
		constructor(tag, doc) {
			this.tagName = String(tag).toUpperCase();
			this._doc = doc;
			this.attributes = new Map();
			this.dataset = {};
			this.style = {};
			this.children = [];
			this.childNodes = [];
			this.parentNode = null;
			this.listeners = new Map();
			this.classList = new MockClassList(this);
			this.disabled = false;
			this.tabIndex = 0;
			this.value = '';
			this.paused = true;
			this.currentTime = 0;
			this.duration = 0;
			this.src = '';
			this.poster = '';
			this._text = '';
		}
		get className() {
			return [...this.classList._set].join(' ');
		}
		set className(val) {
			this.classList._sync(val);
		}
		get id() {
			return this.attributes.get('id') || '';
		}
		set id(val) {
			this.attributes.set('id', String(val));
		}
		get textContent() {
			if (this.childNodes.length === 0) return this._text;
			return this.childNodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join('');
		}
		set textContent(val) {
			this.children = [];
			this.childNodes = [];
			this._text = String(val ?? '');
		}
		setAttribute(name, value) {
			const str = String(value);
			this.attributes.set(name, str);
			if (name === 'class') this.classList._sync(str);
			if (name.startsWith('data-')) {
				const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
				this.dataset[camel] = str;
			}
		}
		getAttribute(name) {
			if (name === 'src') return this.src || this.attributes.get('src') || null;
			return this.attributes.has(name) ? this.attributes.get(name) : null;
		}
		removeAttribute(name) {
			this.attributes.delete(name);
			if (name === 'src') this.src = '';
		}
		append(...nodes) {
			for (const node of nodes) this.appendChild(node);
		}
		appendChild(node) {
			if (typeof node === 'string') {
				this.childNodes.push(node);
				return node;
			}
			if (node.parentNode) node.remove();
			node.parentNode = this;
			this.children.push(node);
			this.childNodes.push(node);
			return node;
		}
		replaceChildren(...nodes) {
			for (const c of this.children) c.parentNode = null;
			this.children = [];
			this.childNodes = [];
			this._text = '';
			this.append(...nodes);
		}
		remove() {
			if (!this.parentNode) return;
			this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
			this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
			this.parentNode = null;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, []);
			this.listeners.get(type).push(fn);
		}
		removeEventListener(type, fn) {
			const list = this.listeners.get(type);
			if (!list) return;
			this.listeners.set(type, list.filter((f) => f !== fn));
		}
		click() {
			const evt = { target: this, preventDefault() {}, stopPropagation() {} };
			for (const fn of this.listeners.get('click') || []) fn(evt);
		}
		focus() {
			this._doc.activeElement = this;
		}
		blur() {
			if (this._doc.activeElement === this) this._doc.activeElement = null;
		}
		pause() {
			this.paused = true;
		}
		load() {}
		getBoundingClientRect() {
			return { left: 0, width: 300, top: 0, height: 42 };
		}
		_matches(sel) {
			if (sel.startsWith('#')) return this.id === sel.slice(1);
			if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
			const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
			if (attrMatch) {
				const [, key, expected] = attrMatch;
				if (!this.attributes.has(key)) return false;
				return expected === undefined ? true : this.attributes.get(key) === expected;
			}
			return this.tagName.toLowerCase() === sel.toLowerCase();
		}
		querySelectorAll(selector) {
			const parts = selector.split(',').map((s) => s.trim());
			const out = [];
			const walk = (node) => {
				for (const child of node.children) {
					if (parts.some((p) => child._matches(p))) out.push(child);
					walk(child);
				}
			};
			walk(this);
			return out;
		}
		querySelector(selector) {
			return this.querySelectorAll(selector)[0] || null;
		}
	}

	const doc = {
		activeElement: null,
		listeners: new Map(),
		createElement(tag) {
			return new MockElement(tag, doc);
		},
		createElementNS(_ns, tag) {
			return new MockElement(tag, doc);
		},
		addEventListener(type, fn) {
			if (!doc.listeners.has(type)) doc.listeners.set(type, []);
			doc.listeners.get(type).push(fn);
		},
		removeEventListener(type, fn) {
			const list = doc.listeners.get(type);
			if (!list) return;
			doc.listeners.set(type, list.filter((f) => f !== fn));
		},
		getElementById(id) {
			return doc.head.querySelector(`#${id}`) || doc.body.querySelector(`#${id}`);
		},
		querySelector(sel) {
			return doc.body.querySelector(sel) || doc.head.querySelector(sel);
		},
		querySelectorAll(sel) {
			return [...doc.head.querySelectorAll(sel), ...doc.body.querySelectorAll(sel)];
		},
	};
	doc.head = new MockElement('head', doc);
	doc.body = new MockElement('body', doc);
	return doc;
}

test('staged EngineWeb/trim.mjs runs shared family/video-trim.mjs with shrinker.video credit and posts choice to Swift', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'ios-video-trim-test-'));
	try {
		const fakeRepo = join(scratch, 'repo');
		const fakeIos = join(fakeRepo, 'ios-jpegxl');
		const fakePkg = join(scratch, 'pkg');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });
		cpSync(join(here, 'JPEGXL', 'JPEGXLAppIcon.icon'), join(fakeIos, 'JPEGXL', 'JPEGXLAppIcon.icon'), { recursive: true });
		mkdirSync(join(fakePkg, 'dist'), { recursive: true });
		writeFileSync(join(fakePkg, 'package.json'), JSON.stringify({ name: 'rapier-jxl', version: '9.0.0' }));
		for (const mod of CARRIED_JXL_MODULES) {
			writeFileSync(join(fakePkg, 'dist', `${mod}.mjs`), 'export default {};\n');
		}

		await stageJpegxlApp({
			repoDir: fakeRepo,
			iosDir: fakeIos,
			packageDir: fakePkg,
			buildNumber: '1',
			skipNodeVectors: true,
		});

		const stagedModule = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', 'vendor', 'video-trim.mjs'));
		const canonicalModule = readFileSync(join(here, '..', 'family', 'video-trim.mjs'));
		assert.equal(Buffer.compare(stagedModule, canonicalModule), 0, 'staged vendor/video-trim.mjs must be identical to repo/family/video-trim.mjs');

		const trimHtml = readFileSync(join(fakeIos, 'JPEGXL', 'EngineWeb', 'trim.html'), 'utf8');
		assert.match(trimHtml, /connect-src 'self' blob: jxl-app:/, 'trim.html CSP must allow jxl-app: connect-src');
		assert.match(trimHtml, /img-src 'self' blob: data: jxl-app:/, 'trim.html CSP must allow jxl-app: img-src');
		assert.match(trimHtml, /media-src 'self' blob: jxl-app:/, 'trim.html CSP must allow jxl-app: media-src');

		const doc = makeMockDocument();
		const posted = [];
		const origDoc = globalThis.document;
		const origWebkit = globalThis.webkit;
		const origTrimGlobal = globalThis.rapierVideoTrim;

		globalThis.document = doc;
		globalThis.webkit = {
			messageHandlers: {
				rapierVideoTrim: {
					postMessage(raw) {
						posted.push(JSON.parse(raw));
					},
				},
			},
		};

		try {
			const trimUrl = `${pathToFileURL(join(fakeIos, 'JPEGXL', 'EngineWeb', 'trim.mjs')).href}?t=${Date.now()}`;
			const { runVideoTrimSession } = await import(trimUrl);

			assert.equal(posted.length, 1);
			assert.deepEqual(posted[0], { type: 'ready' });

			const sessionPromise = runVideoTrimSession({
				width: 1920,
				height: 1080,
				duration: 12,
				videoUrl: './in/trim-1',
				mime: 'video/mp4',
				fileName: 'Clip.mp4',
			});

			await new Promise((r) => setTimeout(r, 10));
			assert.ok(posted.some((m) => m.type === 'opened'), 'trim host must post opened once mounted');
			assert.equal(globalThis.rapierVideoTrim.isOpened(), true, 'isOpened() must be true while sheet is open');
			const overlay = doc.getElementById('trim-overlay');
			assert.ok(overlay?.classList.contains('open'), 'shared #trim-overlay must open');
			const video = doc.getElementById('trim-video');
			assert.equal(video.src, './in/trim-1', 'AVFoundation preview must bind loopback videoUrl');
			const credit = doc.querySelector('.video-trim-credit');
			assert.equal(credit?.textContent, 'powered by shrinker.video');
			const creditLink = credit?.querySelector('a');
			assert.equal(creditLink?.getAttribute('href'), 'https://shrinker.video');

			const resButtons = doc.getElementById('resolution-bar')?.querySelectorAll('[data-resolution]') || [];
			assert.deepEqual(
				resButtons.map((b) => b.dataset.resolution),
				['360', '480', '720', '1080', '0'],
			);

			doc.querySelector('[data-nudge="start:1"]').click();
			doc.querySelector('[data-resolution="480"]').click();
			doc.getElementById('trim-done').click();

			const choice = await sessionPromise;
			assert.deepEqual(choice, {
				start: 1,
				end: 12,
				resolution: 480,
				width: 854,
				height: 480,
				duration: 12,
				sourceWidth: 1920,
				sourceHeight: 1080,
			});
			const doneMsg = posted.find((m) => m.type === 'done');
			assert.deepEqual(doneMsg?.choice, choice);

			posted.length = 0;
			const cancelPromise = runVideoTrimSession({
				width: 640,
				height: 360,
				duration: 8,
				posterUrl: './in/trim-2.poster',
				mime: 'video/x-matroska',
				fileName: 'Clip.mkv',
			});
			await new Promise((r) => setTimeout(r, 10));
			const mbVideo = doc.getElementById('trim-video');
			assert.equal(mbVideo.poster, './in/trim-2.poster');
			assert.equal(mbVideo.src, '');
			globalThis.rapierVideoTrim.close();

			const canceled = await cancelPromise;
			assert.equal(canceled, null);
			assert.equal(globalThis.rapierVideoTrim.isOpened(), false, 'isOpened() must reset to false after cancel');
			assert.ok(posted.some((m) => m.type === 'cancel'));
		} finally {
			globalThis.document = origDoc;
			globalThis.webkit = origWebkit;
			globalThis.rapierVideoTrim = origTrimGlobal;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('hydrateMediaSource skips whole-file hydration above 16 MB and avoids ArrayBuffer double-copy when res.blob exists', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'ios-video-trim-hydrate-'));
	try {
		mkdirSync(join(scratch, 'vendor'), { recursive: true });
		cpSync(join(here, 'JPEGXL', 'EngineWeb', 'trim.mjs'), join(scratch, 'trim.mjs'));
		cpSync(join(here, '..', 'family', 'video-trim.mjs'), join(scratch, 'vendor', 'video-trim.mjs'));
		const { hydrateMediaSource, MAX_BLOB_HYDRATION_BYTES } = await import(
			`${pathToFileURL(join(scratch, 'trim.mjs')).href}?t=${Date.now()}`
		);
		assert.equal(MAX_BLOB_HYDRATION_BYTES, 16 * 1024 * 1024);

		class FakeURL {
			constructor(rel, base) {
				this.href = new URL(rel, base).href;
			}
			static createObjectURL(blob) {
				return `blob:mock/${blob.type}/${blob.size}`;
			}
			static revokeObjectURL() {}
		}

		let fetchedLarge = false;
		const largeByKnown = await hydrateMediaSource('./in/huge-clip', 'video/mp4', {
			loc: { protocol: 'jxl-app:', href: 'jxl-app://local/trim.html' },
			urlApi: FakeURL,
			knownBytes: 24 * 1024 * 1024,
			fetchImpl: async () => {
				fetchedLarge = true;
				throw new Error('should not fetch > 16 MB clip');
			},
		});
		assert.equal(largeByKnown, './in/huge-clip');
		assert.equal(fetchedLarge, false);

		let canceledBody = false;
		const largeByHeader = await hydrateMediaSource('./in/huge-unknown', 'video/mp4', {
			loc: { protocol: 'jxl-app:', href: 'jxl-app://local/trim.html' },
			urlApi: FakeURL,
			knownBytes: 0,
			fetchImpl: async () => ({
				ok: true,
				headers: new Headers({ 'content-length': String(32 * 1024 * 1024), 'content-type': 'video/mp4' }),
				body: {
					async cancel() {
						canceledBody = true;
					},
				},
				async blob() {
					throw new Error('must not buffer > 16 MB body');
				},
				async arrayBuffer() {
					throw new Error('must not buffer > 16 MB body');
				},
			}),
		});
		assert.equal(largeByHeader, './in/huge-unknown');
		assert.equal(canceledBody, true);

		let blobCalled = 0;
		let arrayBufferCalled = 0;
		const small = await hydrateMediaSource('./in/small-clip', 'video/mp4', {
			loc: { protocol: 'jxl-app:', href: 'jxl-app://local/trim.html' },
			urlApi: FakeURL,
			knownBytes: 12,
			fetchImpl: async () => ({
				ok: true,
				headers: new Headers({ 'content-length': '12', 'content-type': 'video/mp4' }),
				async blob() {
					blobCalled += 1;
					return new Blob([new Uint8Array(12)], { type: 'video/mp4' });
				},
				async arrayBuffer() {
					arrayBufferCalled += 1;
					throw new Error('should prefer res.blob() over res.arrayBuffer()');
				},
			}),
		});
		assert.equal(small, 'blob:mock/video/mp4/12');
		assert.equal(blobCalled, 1);
		assert.equal(arrayBufferCalled, 0);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('the trim sheet watchdog waits 45 seconds for the page to load and 12 from its ready message', () => {
	const swift = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift'), 'utf8');
	assert.match(swift, /static let loadWatchdogSeconds = 45/);
	assert.match(swift, /static let openWatchdogSeconds = 12/);
	assert.match(swift, /Self\.stageInKeyWindow\(wk\)\s+startWatchdog\(seconds: Self\.loadWatchdogSeconds\)/);
	assert.match(swift, /case "ready":\s+pageSaidReady = true\s+startWatchdog\(seconds: Self\.openWatchdogSeconds\)\s+openTrimInWebView\(\)/);
	assert.doesNotMatch(swift, /startWatchdog\(\)/);
});

test('the scheme handler delivers a small file in one main-queue hop and streams only large ones', () => {
	const swift = readFileSync(join(here, 'JPEGXL', 'Engine', 'JXLSchemeHandler.swift'), 'utf8');
	assert.match(swift, /static let singleHopBytes: Int = 16 \* 1_048_576/);
	const single = swift.indexOf('length <= Self.singleHopBytes');
	const chunked = swift.indexOf('let accepted = await MainActor.run');
	assert.ok(single > 0 && chunked > single, 'the one-hop branch comes before the chunked loop');
	const branch = swift.slice(single, chunked);
	assert.equal((branch.match(/MainActor\.run/g) ?? []).length, 1, 'one trip to the main thread');
	assert.match(branch, /task\.didReceive\(response\)\s+task\.didReceive\(body\)\s+self\.finishActiveTaskOnMain/);
});

test('the trim sheet is put into the app\'s words as it appears', async () => {
	const { speakWith } = await import('./JPEGXL/EngineWeb/trim.mjs');
	const text = (data) => ({ nodeType: 3, data });
	const element = (label, ...childNodes) => ({
		nodeType: 1, label, childNodes,
		getAttribute() { return this.label; },
		setAttribute(name, value) { assert.equal(name, 'aria-label'); this.label = value; },
	});
	const done = text('Done'), body = element(null, element('Trim start', done), text('00:00:01.000'));
	let changed;
	const before = globalThis.MutationObserver;
	globalThis.MutationObserver = class { constructor(run) { changed = run; } observe() {} };
	try {
		assert.equal(speakWith(undefined, { body }), null);
		assert.ok(speakWith({ Done: '완료', 'Trim start': '시작', 'Pause selection': '일시정지' }, { body }));
		assert.equal(done.data, '완료');
		assert.equal(body.childNodes[0].label, '시작');
		assert.equal(body.childNodes[1].data, '00:00:01.000');
		const play = element('Pause selection');
		changed([{ type: 'attributes', target: play }, { type: 'childList', addedNodes: [text('Done')] }]);
		assert.equal(play.label, '일시정지');
	} finally { globalThis.MutationObserver = before; }
	const screen = readFileSync(new URL('./JPEGXL/UI/JXLAnimationMakerScreen.swift', import.meta.url), 'utf8');
	const sheet = readFileSync(new URL('../family/video-trim.mjs', import.meta.url), 'utf8').split('export function mountVideoTrim').pop();
	for (const [, label] of sheet.matchAll(/'aria-label': '([^']+)'/g)) assert.ok(screen.includes(`"${label}": String(localized:`), label);
});
