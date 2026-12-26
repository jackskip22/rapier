// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { Blob } from 'node:buffer';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { videoPlan as framesVideoPlan } from '../jxl/frames.mjs';
import { createMediabunnyReader } from '../jxl/mediabunny-reader.mjs';
import { videoPlan as pageVideoPlan } from './JPEGXL/EngineWeb/page.mjs';
import { MEDIABUNNY_SHA256, resolveMediabunnySources, stageJpegxlApp } from './stage-jxl.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
const clipsDir = process.env.JXL_CLIPS ?? join(packetRoot, 'context', 'clips');

function classifyContainerByBytes(bytes) {
	if (!bytes || bytes.length === 0) return null;
	const u32 = (at) =>
		at + 4 <= bytes.length
			? ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0
			: null;
	const fourcc = (at) =>
		at + 4 <= bytes.length
			? String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
			: null;

	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) return null;
	if (bytes.length >= 12 && fourcc(4) === 'JXL ') return null;
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return null;
	if (bytes.length >= 4 && bytes[0] === 0x89 && fourcc(0).slice(1) === 'PNG') return null;
	if (
		bytes.length >= 4 &&
		((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
			(bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
	) {
		return null;
	}
	const h4 = fourcc(0);
	if (h4 === 'GIF8' || h4 === 'fLaC' || h4 === '#EXT') return null;
	if ((h4 === 'RIFF' || h4 === 'RIFX' || h4 === 'RF64') && ['WEBP', 'WAVE'].includes(fourcc(8))) {
		return null;
	}

	const firstSize = u32(0);
	const firstType = fourcc(4);
	if (firstSize !== null && (firstType === 'ftyp' || firstType === 'styp')) {
		const brand = fourcc(firstSize === 1 ? 16 : 8);
		if (!brand) return null;
		if (
			/^(avi[fs]|hei[cfmsx]|hev[cx]|mif1|msf1|jxl |crx )$/.test(brand)
		) {
			return null;
		}
		return brand === 'qt  '
			? { route: 'avFoundation', mime: 'video/quicktime' }
			: { route: 'avFoundation', mime: 'video/mp4' };
	}
	let cursor = 0;
	for (let i = 0; i < 10; i++) {
		const sz = u32(cursor);
		const tp = fourcc(cursor + 4);
		if (sz === null || !tp || sz < 8) break;
		if (tp === 'moov' || tp === 'moof' || tp === 'sidx' || tp === 'mdat') {
			return { route: 'avFoundation', mime: 'video/mp4' };
		}
		if (tp === 'emsg' || tp === 'prft' || tp === 'free' || tp === 'skip' || tp === 'wide') {
			cursor += sz;
		} else {
			break;
		}
	}

	if (
		bytes.length >= 5 &&
		bytes[0] === 0x1a &&
		bytes[1] === 0x45 &&
		bytes[2] === 0xdf &&
		bytes[3] === 0xa3
	) {
		const readVint = (at, keepMarker) => {
			if (at >= bytes.length || bytes[at] === 0) return null;
			let mask = 0x80;
			let len = 1;
			while (len <= 8 && (bytes[at] & mask) === 0) {
				mask >>= 1;
				len++;
			}
			if (len > 8 || at + len > bytes.length) return null;
			let val = keepMarker ? bytes[at] : bytes[at] & ~mask;
			for (let i = 1; i < len; i++) val = val * 256 + bytes[at + i];
			return { val, len };
		};
		const hdr = readVint(4, false);
		if (!hdr) return null;
		const end = Math.min(bytes.length, 4 + hdr.len + hdr.val);
		let docType = 'matroska';
		let pos = 4 + hdr.len;
		while (pos < end) {
			const id = readVint(pos, true);
			if (!id) break;
			const sz = readVint(pos + id.len, false);
			if (!sz || pos + id.len + sz.len + sz.val > end) break;
			const start = pos + id.len + sz.len;
			if (id.val === 0x4282) {
				docType = Buffer.from(bytes.subarray(start, start + sz.val))
					.toString('ascii')
					.replace(/\0+$/, '')
					.toLowerCase();
			}
			pos = start + sz.val;
		}
		if (docType === 'webm') return { route: 'mediabunny', mime: 'video/webm' };
		if (docType === 'matroska') return { route: 'mediabunny', mime: 'video/x-matroska' };
		return null;
	}

	if (h4 === 'OggS') return { route: 'mediabunny', mime: 'application/ogg' };

	if (bytes[0] === 0x47 && (bytes.length === 188 || bytes[188] === 0x47 || bytes[204] === 0x47)) {
		return { route: 'mediabunny', mime: 'video/mp2t' };
	}
	if (bytes[4] === 0x47 && (bytes.length === 192 || bytes[196] === 0x47)) {
		return { route: 'mediabunny', mime: 'video/mp2t' };
	}
	return null;
}

function loadMediabunnyInNode() {
	const { vendorGzPath } = resolveMediabunnySources();
	const source = gunzipSync(readFileSync(vendorGzPath)).toString('utf8');
	const ctx = {
		module: { exports: {} },
		exports: {},
		Blob,
		TextDecoder,
		TextEncoder,
		Uint8Array,
		Uint8ClampedArray,
		Int8Array,
		Uint16Array,
		Int16Array,
		Uint32Array,
		Int32Array,
		Float32Array,
		Float64Array,
		DataView,
		ArrayBuffer,
		Promise,
		Math,
		Number,
		String,
		Boolean,
		Object,
		Array,
		Map,
		Set,
		WeakMap,
		WeakSet,
		Symbol,
		RegExp,
		Error,
		TypeError,
		RangeError,
		URL,
		console,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		performance,
	};
	ctx.globalThis = ctx;
	vm.runInNewContext(source, ctx);
	return { Mediabunny: ctx.module.exports, ctx, source };
}

test('EngineWeb/page.mjs videoPlan matches repo/jxl/frames.mjs videoPlan identically across edge cases', () => {
	const cases = [
		[640, 360, 12, { fps: 30, longSide: 720, budget: 80_000_000 }],
		[3840, 2160, 10, { fps: 30, longSide: 720, budget: 80_000_000 }],
		[1920, 1080, 95, { fps: 24, longSide: 1920, budget: 80_000_000 }],
		[1080, 1920, 12, { fps: 30, longSide: 1280, budget: 5_000_000 }],
		[640, 360, 2, { fps: 15, longSide: 480, budget: 80_000_000 }],
		[1920, 1080, 10, { fps: 30, width: 854, height: 480, budget: 80_000_000 }],
		[1920, 1080, 4, { fps: 30, width: 1280, height: 720, budget: 80_000_000 }],
		[1080, 1920, 6, { fps: 30, width: 480, height: 854, budget: 80_000_000 }],
		[7680, 4320, 2, { fps: 30, width: 7680, height: 4320, budget: 80_000_000 }],
	];
	for (const [w, h, sec, opts] of cases) {
		assert.deepEqual(pageVideoPlan(w, h, sec, opts), framesVideoPlan(w, h, sec, opts));
	}
});

test('byte-header router and Mediabunny 1.66.5 demux every clip in context/clips/ in presentation order without WebCodecs', async (t) => {
	if (!existsSync(clipsDir)) return t.skip('no context/clips directory');
	const { Mediabunny: M } = loadMediabunnyInNode();

	const expectedByClip = {
		'mkv-h264-gop10s.mkv': {
			route: 'mediabunny',
			mime: 'video/x-matroska',
			formatName: 'Matroska',
			codec: 'avc',
			width: 640,
			height: 360,
			packets: 360,
		},
		'mov-hevc.mov': {
			route: 'avFoundation',
			mime: 'video/quicktime',
			formatName: 'QuickTime File Format',
			codec: 'hevc',
			width: 640,
			height: 360,
			packets: 360,
		},
		'mp4-h264.mp4': {
			route: 'avFoundation',
			mime: 'video/mp4',
			formatName: 'MP4',
			codec: 'avc',
			width: 640,
			height: 360,
			packets: 360,
		},
		'webm-vp9.webm': {
			route: 'mediabunny',
			mime: 'video/webm',
			formatName: 'WebM',
			codec: 'vp9',
			width: 640,
			height: 360,
			packets: 360,
		},
	};

	const clipFiles = readdirSync(clipsDir).sort();
	assert.deepEqual(clipFiles, Object.keys(expectedByClip).sort());

	for (const name of clipFiles) {
		const raw = readFileSync(join(clipsDir, name));
		const expected = expectedByClip[name];

		const classified = classifyContainerByBytes(raw.subarray(0, 4096));
		assert.deepEqual(classified, { route: expected.route, mime: expected.mime }, `router mismatch on ${name}`);

		const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(new Blob([raw])) });
		try {
			const fmt = await input.getFormat();
			assert.equal(fmt.name, expected.formatName);
			assert.equal(fmt.mimeType.toLowerCase(), expected.mime);

			const track = await input.getPrimaryVideoTrack();
			const audio = await input.getPrimaryAudioTrack();
			assert.ok(track, `${name} must expose a primary video track`);
			assert.ok(audio, `${name} must expose its audio track`);
			assert.equal(track.codec, expected.codec);
			assert.equal(await track.getDisplayWidth(), expected.width);
			assert.equal(await track.getDisplayHeight(), expected.height);

			const origin = await track.getFirstTimestamp();
			const end = (await track.getDurationFromMetadata()) ?? (await track.computeDuration());
			const duration = end - origin;
			assert.equal(origin, 0);
			assert.ok(duration >= 11.99 && duration <= 12.05, `unexpected duration ${duration} for ${name}`);

			const sink = new M.EncodedPacketSink(track);
			const rawTimestamps = [];
			for await (const pkt of sink.packets()) {
				assert.ok(pkt.data.byteLength > 0);
				rawTimestamps.push(pkt.timestamp);
			}
			assert.equal(rawTimestamps.length, expected.packets);

			const presentationOrder = [...rawTimestamps].sort((a, b) => a - b);
			assert.ok(Math.abs(presentationOrder[0] - 0) < 1e-3);
			assert.ok(Math.abs(presentationOrder.at(-1) - 11.966667) < 2e-3);
			for (let i = 1; i < presentationOrder.length; i++) {
				const step = presentationOrder[i] - presentationOrder[i - 1];
				assert.ok(step > 0.03 && step < 0.036, `${name} presentation step ${step} at index ${i}`);
			}
		} finally {
			input.dispose();
		}
	}
});

test('createMediabunnyReader reads every clip in context/clips/ in order with right timestamps and trims mid-GOP', async (t) => {
	if (!existsSync(clipsDir)) return t.skip('no context/clips directory');
	const { Mediabunny: M, ctx } = loadMediabunnyInNode();

	class FakeCanvas2DContext {
		constructor(canvas) {
			this.canvas = canvas;
			this._pixels = new Uint8ClampedArray(canvas.width * canvas.height * 4);
		}
		clearRect() {
			this._pixels.fill(0);
		}
		save() {}
		restore() {}
		translate() {}
		rotate() {}
		scale() {}
		drawImage(src) {
			const marker = src?._markerByte ?? src?._ctx?._pixels?.[0] ?? 128;
			for (let i = 0; i < this._pixels.length; i += 4) {
				this._pixels[i] = marker;
				this._pixels[i + 1] = 80;
				this._pixels[i + 2] = 160;
				this._pixels[i + 3] = 255;
			}
		}
		getImageData(x, y, w, h) {
			return { data: new Uint8ClampedArray(this._pixels.subarray(0, w * h * 4)), width: w, height: h };
		}
	}

	class FakeOffscreenCanvas {
		constructor(width, height) {
			this.width = width;
			this.height = height;
			this._ctx = null;
		}
		getContext() {
			return (this._ctx ??= new FakeCanvas2DContext(this));
		}
	}
	ctx.OffscreenCanvas = FakeOffscreenCanvas;
	ctx.OffscreenCanvasRenderingContext2D = FakeCanvas2DContext;
	globalThis.OffscreenCanvas ??= FakeOffscreenCanvas;
	globalThis.OffscreenCanvasRenderingContext2D ??= FakeCanvas2DContext;

	class SyntheticPacketDecoder extends M.CustomVideoDecoder {
		static supports() {
			return true;
		}
		init() {
			this._dpb = [];
		}
		_drain(keepCount) {
			this._dpb.sort((a, b) => a.timestamp - b.timestamp);
			while (this._dpb.length > keepCount) {
				this.onSample(this._dpb.shift());
			}
		}
		decode(packet) {
			if (packet.type === 'key' && this._dpb.length > 0) {
				this._drain(0);
			}
			const w = this.config.codedWidth || 640;
			const h = this.config.codedHeight || 360;
			const tag = Math.round(packet.timestamp * 30) & 0xff;
			const srcCanvas = new FakeOffscreenCanvas(w, h);
			srcCanvas._markerByte = tag;
			const sample = new M.VideoSample(srcCanvas, {
				timestamp: packet.timestamp,
				duration: packet.duration || 1 / 30,
			});
			this._dpb.push(sample);
			this._drain(8);
		}
		flush() {
			this._drain(0);
		}
		close() {
			for (const s of this._dpb) s.close?.();
			this._dpb.length = 0;
		}
	}
	M.registerDecoder(SyntheticPacketDecoder);

	const reader = createMediabunnyReader(M);
	assert.equal(reader.version, '1.66.5');

	for (const name of readdirSync(clipsDir).sort()) {
		const raw = readFileSync(join(clipsDir, name));
		const blob = new Blob([raw]);

		const info = await reader.probe(blob);
		assert.equal(info.width, 640);
		assert.equal(info.height, 360);
		assert.equal(info.sound, true);
		assert.ok(info.duration >= 11.99 && info.duration <= 12.05);

		const res = await reader.read(
			blob,
			{
				say: () => {},
				progress: () => {},
				start: 0,
				end: 2.0,
				fps: 15,
				longSide: 480,
				budget: 80_000_000,
			},
			pageVideoPlan,
		);
		assert.equal(res.width, 480);
		assert.equal(res.height, 270);
		assert.equal(res.fps, 15);
		assert.equal(res.sound, true);
		assert.equal(res.cut, false);
		assert.ok(res.frames.length >= 20 && res.frames.length <= 30, `${name} unexpected frame count ${res.frames.length}`);
		const totalDurationMs = res.frames.reduce((sum, f) => sum + f.duration, 0);
		assert.ok(Math.abs(totalDurationMs - 2000) < 2, `${name} expected 2000 ms total duration, got ${totalDurationMs}`);

		const markers = res.frames.map((f) => f.data[0]);
		for (let i = 1; i < markers.length; i++) {
			assert.ok(markers[i] > markers[i - 1], `${name} frame ${i} out of presentation order: ${markers}`);
		}
	}

	const mkvRaw = readFileSync(join(clipsDir, 'mkv-h264-gop10s.mkv'));
	const trimmed = await reader.read(
		new Blob([mkvRaw]),
		{
			say: () => {},
			progress: () => {},
			start: 5.0,
			end: 6.0,
			fps: 10,
			longSide: 320,
			budget: 80_000_000,
		},
		pageVideoPlan,
	);
	assert.equal(trimmed.width, 320);
	assert.equal(trimmed.height, 180);
	assert.ok(trimmed.frames.length >= 9 && trimmed.frames.length <= 10);
	const trimmedMs = trimmed.frames.reduce((sum, f) => sum + f.duration, 0);
	assert.ok(Math.abs(trimmedMs - 1000) < 2);
	assert.equal(trimmed.frames[0].data[0], 150);
	for (let i = 1; i < trimmed.frames.length; i++) {
		assert.ok(trimmed.frames[i].data[0] > trimmed.frames[i - 1].data[0]);
	}
});

test('EngineWeb/page.mjs leaves Mediabunny unloaded during worker jobs and lazily loads it on first probeVideo', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'jxl-page-lazy-mb-'));
	try {
		const fakeRepo = join(scratch, 'repo');
		const fakeIos = join(fakeRepo, 'ios-jpegxl');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });
		if (!existsSync(resolve(here, '..', 'family', 'video-trim.mjs'))) return;
		const vendorJxlDir = resolve(here, '..', 'images', 'vendor', 'rapier-jxl');
		const hasCompleteVendor = ['max', 'jpeg', 'decode', 'verify', 'metadata', 'animation', 'hdr']
			.every((m) => existsSync(join(vendorJxlDir, `${m}.mjs`)));
		const pkgCandidates = [
			process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ),
			join(packetRoot, 'context', 'jxl9', 'jpegxl-9.0.0-candidate.tgz'),
			join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
			join(packetRoot, 'context', 'package', 'jpegxl-9.0.0.tgz'),
		].filter(Boolean);
		const pkgTgz = pkgCandidates.find((p) => existsSync(p)) || null;
		if (!hasCompleteVendor && !pkgTgz && !process.env.JXL_PACKAGE) return;

		const summary = await stageJpegxlApp({
			repoDir: fakeRepo,
			iosDir: fakeIos,
			packageTgz: pkgTgz,
			skipNodeVectors: true,
		});
		const mbPin = summary.hostFiles.find((h) => h.path === 'vendor/mediabunny-1.66.5.min.js');
		assert.equal(mbPin.sha256, MEDIABUNNY_SHA256);

		const webDir = join(fakeIos, 'JPEGXL', 'EngineWeb');
		const workerMessages = [];
		const swiftMessages = [];
		let scriptLoads = 0;

		const origWorker = globalThis.Worker;
		const origLocation = globalThis.location;
		const origWebkit = globalThis.webkit;
		const origDocument = globalThis.document;
		const origMediabunny = globalThis.Mediabunny;
		const origFetch = globalThis.fetch;

		class StubWorker {
			constructor() {
				queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } }));
			}
			postMessage(msg) {
				workerMessages.push(msg);
			}
			terminate() {}
		}

		globalThis.Worker = StubWorker;
		globalThis.location = { href: pathToFileURL(join(webDir, 'encoder.html')).href };
		globalThis.webkit = {
			messageHandlers: {
				rapierJXL: {
					postMessage(raw) {
						swiftMessages.push(JSON.parse(raw));
					},
				},
			},
		};
		delete globalThis.Mediabunny;

		const { Mediabunny: realM } = loadMediabunnyInNode();
		globalThis.document = {
			createElement(tag) {
				assert.equal(tag, 'script');
				return { src: '', async: false, remove() {} };
			},
			head: {
				append(scriptEl) {
					scriptLoads += 1;
					globalThis.Mediabunny = realM;
					queueMicrotask(() => scriptEl.onload?.());
				},
			},
		};

		const webmSample = existsSync(join(clipsDir, 'webm-vp9.webm'))
			? readFileSync(join(clipsDir, 'webm-vp9.webm'))
			: Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);

		globalThis.fetch = async (urlStr) => {
			if (String(urlStr).startsWith('./in/')) {
				return {
					ok: true,
					status: 200,
					async blob() {
						return new Blob([webmSample], { type: 'video/webm' });
					},
				};
			}
			return { ok: true, status: 204 };
		};

		try {
			await import(`${pathToFileURL(join(webDir, 'page.mjs')).href}?t=${Date.now()}`);
			assert.equal(scriptLoads, 0, 'Mediabunny must not load on page boot');
			assert.equal(globalThis.rapierJXL.hasLoadedMediabunny(), false);

			globalThis.rapierJXL.run({ id: 'still-1', op: 'encode' });
			assert.equal(workerMessages.length, 1);
			assert.equal(scriptLoads, 0, 'Mediabunny must stay unloaded during still-image jobs');
			assert.equal(globalThis.rapierJXL.hasLoadedMediabunny(), false);

			globalThis.rapierJXL.run({
				id: 'vid-1',
				op: 'probeVideo',
				mime: 'video/webm',
				fileName: 'webm-vp9.webm',
				includePoster: false,
			});
			const terminal = await new Promise((res) => {
				const check = () => {
					const found = swiftMessages.find(
						(m) => m.id === 'vid-1' && (m.type === 'done' || m.type === 'error'),
					);
					if (found) res(found);
					else setTimeout(check, 5);
				};
				check();
			});
			assert.equal(scriptLoads, 1, 'Mediabunny script loads lazily once when video job arrives');
			assert.equal(workerMessages.length, 1, 'Video job runs on page, not in still encoder worker');
			assert.ok(terminal.type === 'done' || terminal.type === 'error');
		} finally {
			globalThis.Worker = origWorker;
			globalThis.location = origLocation;
			globalThis.webkit = origWebkit;
			globalThis.document = origDocument;
			globalThis.Mediabunny = origMediabunny;
			globalThis.fetch = origFetch;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('EngineWeb/page.mjs reads video inputs via HTTP byte ranges (StreamSource) without whole-blob fetches', async () => {
	const { Mediabunny: M } = loadMediabunnyInNode();
	class ProbeOnlyDecoder extends M.CustomVideoDecoder {
		static supports() {
			return true;
		}
		init() {}
		decode() {}
		flush() {}
		close() {}
	}
	M.registerDecoder(ProbeOnlyDecoder);

	const target = new M.BufferTarget();
	const output = new M.Output({ format: new M.MkvOutputFormat(), target });
	const vsrc = new M.EncodedVideoPacketSource('vp9');
	output.addVideoTrack(vsrc);
	await output.start();
	const framePayload = new Uint8Array(64 * 1024);
	for (let i = 0; i < 90; i++) {
		await vsrc.add(
			new M.EncodedPacket(framePayload, i % 30 === 0 ? 'key' : 'delta', i / 30, 1 / 30),
			i === 0 ? { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 640, codedHeight: 360 } } : undefined,
		);
	}
	await output.finalize();
	const mkvBytes = new Uint8Array(target.buffer);
	assert.ok(mkvBytes.byteLength > 5_000_000, 'synthetic MKV should be > 5 MB');

	const scratch = mkdtempSync(join(tmpdir(), 'jxl-page-range-mb-'));
	try {
		const webDir = join(scratch, 'EngineWeb');
		const vendorDir = join(webDir, 'vendor');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), webDir, { recursive: true });
		cpSync(resolve(here, '..', 'jxl', 'mediabunny-reader.mjs'), join(vendorDir, 'mediabunny-reader.mjs'));

		const swiftMessages = [];
		const fetchLog = [];
		let blobCalls = 0;

		const origWorker = globalThis.Worker;
		const origLocation = globalThis.location;
		const origWebkit = globalThis.webkit;
		const origMediabunny = globalThis.Mediabunny;
		const origFetch = globalThis.fetch;

		class StubWorker {
			postMessage() {}
			terminate() {}
		}

		globalThis.Worker = StubWorker;
		globalThis.location = { href: pathToFileURL(join(webDir, 'encoder.html')).href };
		globalThis.webkit = {
			messageHandlers: {
				rapierJXL: {
					postMessage(raw) {
						swiftMessages.push(JSON.parse(raw));
					},
				},
			},
		};
		globalThis.Mediabunny = M;
		globalThis.fetch = async (urlStr, init = {}) => {
			if (!String(urlStr).startsWith('./in/')) {
				return { ok: true, status: 204 };
			}
			const method = String(init.method || 'GET').toUpperCase();
			if (method === 'HEAD') {
				fetchLog.push({ method: 'HEAD', range: null, bytes: 0 });
				return {
					ok: true,
					status: 200,
					headers: new Headers({
						'Accept-Ranges': 'bytes',
						'Content-Length': String(mkvBytes.byteLength),
					}),
					async blob() {
						blobCalls += 1;
						throw new Error('HEAD must not call blob()');
					},
				};
			}
			const rangeHeader = init.headers?.Range || init.headers?.range || null;
			assert.ok(rangeHeader, `GET ${urlStr} must carry a Range header instead of downloading the whole file`);
			const match = /^bytes=(\d+)-(\d+)$/.exec(String(rangeHeader));
			assert.ok(match, `unexpected Range header: ${rangeHeader}`);
			const start = Number(match[1]);
			const end = Math.min(Number(match[2]), mkvBytes.byteLength - 1);
			const slice = mkvBytes.slice(start, end + 1);
			fetchLog.push({ method: 'GET', range: [start, end], bytes: slice.byteLength });
			return {
				ok: true,
				status: 206,
				headers: new Headers({
					'Accept-Ranges': 'bytes',
					'Content-Range': `bytes ${start}-${end}/${mkvBytes.byteLength}`,
					'Content-Length': String(slice.byteLength),
				}),
				async arrayBuffer() {
					return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
				},
				async blob() {
					blobCalls += 1;
					throw new Error('Range GET must not call blob()');
				},
			};
		};

		const waitTerminal = (id) =>
			new Promise((res) => {
				const check = () => {
					const found = swiftMessages.find(
						(m) => m.id === id && (m.type === 'done' || m.type === 'error'),
					);
					if (found) res(found);
					else setTimeout(check, 5);
				};
				check();
			});

		try {
			await import(`${pathToFileURL(join(webDir, 'page.mjs')).href}?t=${Date.now()}`);

			globalThis.rapierJXL.run({
				id: 'range-direct',
				op: 'probeVideo',
				mime: 'video/x-matroska',
				fileName: 'large.mkv',
				byteCount: mkvBytes.byteLength,
				includePoster: false,
			});
			const res1 = await waitTerminal('range-direct');
			assert.equal(res1.type, 'done', `expected done, got ${JSON.stringify(res1)}`);
			assert.equal(res1.meta.width, 640);
			assert.equal(res1.meta.height, 360);
			assert.ok(res1.meta.duration >= 2.95 && res1.meta.duration <= 3.05);
			assert.equal(blobCalls, 0);
			assert.equal(fetchLog.filter((r) => r.method === 'HEAD').length, 0);
			assert.ok(fetchLog.length > 0 && fetchLog.every((r) => r.method === 'GET' && r.range !== null));
			const totalRead1 = fetchLog.reduce((sum, r) => sum + r.bytes, 0);
			assert.ok(
				totalRead1 < mkvBytes.byteLength,
				`probeVideo should read less than the whole file (${totalRead1} vs ${mkvBytes.byteLength})`,
			);

			fetchLog.length = 0;
			globalThis.rapierJXL.run({
				id: 'range-head',
				op: 'probeVideo',
				mime: 'video/x-matroska',
				fileName: 'large.mkv',
				includePoster: false,
			});
			const res2 = await waitTerminal('range-head');
			assert.equal(res2.type, 'done', `expected done, got ${JSON.stringify(res2)}`);
			assert.equal(res2.meta.width, 640);
			assert.equal(res2.meta.height, 360);
			assert.equal(blobCalls, 0);
			assert.equal(fetchLog.filter((r) => r.method === 'HEAD').length, 1);
			assert.ok(fetchLog.filter((r) => r.method === 'GET').every((r) => r.range !== null));
		} finally {
			globalThis.Worker = origWorker;
			globalThis.location = origLocation;
			globalThis.webkit = origWebkit;
			globalThis.Mediabunny = origMediabunny;
			globalThis.fetch = origFetch;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
