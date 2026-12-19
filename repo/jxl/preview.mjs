// SPDX-License-Identifier: AGPL-3.0-only
import {crc32} from '../images/crc32.mjs';
import {previewOf} from './dng.mjs';

const videoFile = file => /^video\//.test(file.type) || /\.(?:mp4|m4v|mov|webm|ogv|mkv|avi)$/i.test(file.name || '');

function firstFrame(url, signal) {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const video = document.createElement('video');
		video.muted = true; video.playsInline = true; video.preload = 'auto';
		let settled = false;
		const abort = () => finish(signal.reason), timer = setTimeout(() => finish(new Error('Video preview timed out')), 15000);
		const finish = (error, blob) => {
			if (settled) return; settled = true;
			clearTimeout(timer); signal.removeEventListener('abort', abort);
			video.onloadeddata = video.onerror = null; video.removeAttribute('src'); video.load();
			error ? reject(error) : resolve(blob);
		};
		signal.addEventListener('abort', abort, {once: true});
		video.onloadeddata = () => {
			const canvas = document.createElement('canvas'), scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
			try {
				canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
				canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
				canvas.toBlob(blob => { canvas.width = canvas.height = 0; finish(blob ? null : new Error('Video preview unavailable'), blob); });
			} catch (error) { canvas.width = canvas.height = 0; finish(error); }
		};
		video.onerror = () => finish(new Error('Video preview unavailable'));
		video.src = url;
	});
}

async function hdrPicture(images, bytes, signal) {
	const {width, height, data} = await images.codec('decode', bytes, {format: 'uint16', unpremultiplyAlpha: true, maxPixels: 268435456,
		colorSpace: {space: 'rgb', primaries: 'rec2020', transferFunction: 'pq'}}, {signal});
	const row = width * 8 + 1, raw = new Uint8Array(row * height);
	for (let y = 0; y < height; y++) for (let x = 0, at = y * row + 1, from = y * width * 4; x < width * 4; x++, at += 2) {
		const value = data[from + x]; raw[at] = value >> 8; raw[at + 1] = value & 255;
	}
	const idat = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
	signal.throwIfAborted();
	const chunk = (name, body) => {
		const out = new Uint8Array(body.length + 12), view = new DataView(out.buffer);
		view.setUint32(0, body.length); for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i); out.set(body, 8);
		view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
		return out;
	};
	const ihdr = new Uint8Array(13), head = new DataView(ihdr.buffer);
	head.setUint32(0, width); head.setUint32(4, height); ihdr[8] = 16; ihdr[9] = 6;
	return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('cICP', new Uint8Array([9, 16, 0, 1])), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))], {type: 'image/png'});
}

export function createPicture(update) {
	let current = null, active = null, waiting = null, closed = false;
	const notify = value => { try { update(value); } catch (_) {} };
	function cancel() {
		if (waiting) { waiting.resolve(); waiting = null; }
		active?.controller.abort();
	}
	async function load(job) {
		const controller = new AbortController(), {signal} = controller;
		active = {controller, job};
		let url = null;
		try {
			const images = globalThis.RapierEmbeddedImages;
			let blob = job.input, jxl = blob.type === 'image/jxl';
			if (!jxl && (!blob.type || blob.type === 'application/octet-stream')) {
				const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
				jxl = head[0] === 0xff && head[1] === 0x0a || [0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10].every((v, i) => head[i] === v);
			}
			const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
			if (!jxl && (head[0] === 0x49 && head[1] === 0x49 && head[2] === 42 || head[0] === 0x4D && head[1] === 0x4D && head[3] === 42)) {
				const preview = previewOf(new Uint8Array(await blob.arrayBuffer()));
				if (preview) blob = new Blob([preview], {type: 'image/jpeg'});
			}
			if (jxl) {
				if (!await images.whenJxlDisplayKnown()) {
					const bytes = new Uint8Array(await blob.arrayBuffer());
					blob = globalThis.RapierImageAssets.inspectJPEGXL(bytes).hdr ? await hdrPicture(images, bytes, signal) : await images.previewBlob(bytes, {signal, maxPixels: 268435456});
				} else if (blob.type !== 'image/jxl') blob = new Blob([blob], {type: 'image/jxl'});
			}
			signal.throwIfAborted();
			url = URL.createObjectURL(blob);
			if (job.video) {
				const poster = await firstFrame(url, signal);
				signal.throwIfAborted(); URL.revokeObjectURL(url); url = null;
				url = URL.createObjectURL(poster);
			}
			await images.nativeImage(url, {signal});
			signal.throwIfAborted();
			if (closed || waiting) return;
			const previous = current;
			current = {url}; url = null;
			notify(current);
			if (previous) URL.revokeObjectURL(previous.url);
		} catch (_) {
		} finally {
			if (url) URL.revokeObjectURL(url);
			active = null; job.resolve();
			if (waiting && !closed) { const next = waiting; waiting = null; void load(next); }
		}
	}
	function put(input, {video = false} = {}) {
		if (closed) return Promise.resolve();
		cancel();
		return new Promise(resolve => {
			const job = {input, video, resolve};
			if (active) waiting = job; else void load(job);
		});
	}
	return Object.freeze({
		source(file) { return put(file, {video: videoFile(file)}); },
		finish(blob) { return put(blob); },
		stop() { cancel(); },
		close() {
			if (closed) return;
			closed = true; cancel(); notify(null);
			if (current) URL.revokeObjectURL(current.url);
			current = null;
		},
	});
}
