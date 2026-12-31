// SPDX-License-Identifier: AGPL-3.0-only
import {pngChunk, writePng} from '../images/png-write.mjs';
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
		video.onloadeddata = async () => {
			const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
			const canvas = new OffscreenCanvas(Math.max(1, Math.round(video.videoWidth * scale)), Math.max(1, Math.round(video.videoHeight * scale)));
			try {
				canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
				finish(null, await canvas.convertToBlob({type: 'image/png'}));
			} catch (error) { finish(error); }
			finally { canvas.width = canvas.height = 0; }
		};
		video.onerror = () => finish(new Error('Video preview unavailable'));
		video.src = url;
	});
}

async function hdrPicture(images, bytes, signal) {
	const picture = await images.codec('decode', bytes, {format: 'uint16', unpremultiplyAlpha: true, maxPixels: 268435456,
		colorSpace: {space: 'rgb', primaries: 'rec2020', transferFunction: 'pq'}}, {signal});
	const png = await writePng(picture, [pngChunk('cICP', Uint8Array.of(9, 16, 0, 1))]);
	signal.throwIfAborted();
	return new Blob([png], {type: 'image/png'});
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
				const head = await blob.slice(0, 12).bytes();
				jxl = head[0] === 0xff && head[1] === 0x0a || [0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10].every((v, i) => head[i] === v);
			}
			const head = await blob.slice(0, 4).bytes();
			if (!jxl && (head[0] === 0x49 && head[1] === 0x49 && head[2] === 42 || head[0] === 0x4D && head[1] === 0x4D && head[3] === 42)) {
				const preview = previewOf(await blob.bytes());
				if (preview) blob = new Blob([preview], {type: 'image/jpeg'});
			}
			if (jxl) {
				if (!await images.whenJxlDisplayKnown()) {
					const bytes = await blob.bytes();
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
