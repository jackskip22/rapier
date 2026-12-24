// SPDX-License-Identifier: AGPL-3.0-only
import {checkCanvas} from '../images/damaged.mjs';

export const FRAME_PIXELS = 80_000_000, PIXELS = 24_000_000;
export const FRAMES = 3600, DOCUMENT_BYTES = 16 * 1024 * 1024;
export const FPS = 30, LONG_SIDE = 1920, SHORT_LONG_SIDE = 480, SECONDS = 60;
export const PIXEL_RATE = 16_000_000;

const ascii = (bytes, at, text) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
export function mediaKind(bytes, type = '') {
	if (ascii(bytes, 0, 'GIF8')) return 'image/gif';
	if (bytes[0] === 0x89 && ascii(bytes, 1, 'PNG')) {
		for (let at = 8; at + 8 <= bytes.length;) {
			const length = (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
			if (ascii(bytes, at + 4, 'acTL')) return 'image/png';
			if (ascii(bytes, at + 4, 'IDAT')) return '';
			at += 12 + length;
		}
		return '';
	}
	if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBPVP8X')) return bytes[20] & 2 ? 'image/webp' : '';
	if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) return 'video';
	if (ascii(bytes, 4, 'ftyp')) { const brand = String.fromCharCode(...bytes.subarray(8, 12)); return brand === 'avis' ? 'image/avif' : /^(avif|hei[cfmsx]|hev[cx]|mif1|msf1|jxl )/.test(brand) ? '' : 'video'; }
	return /^video\//.test(type) ? 'video' : '';
}

const stopped = () => new DOMException('Image processing canceled', 'AbortError');
const shown = text => Object.assign(new Error(text), {shown: true});
const playbackFailure = text => Object.assign(shown(text), {code: 'video_playback'});

async function rgbaOf(image, width, height) {
	const order = {RGBA: [0, 1, 2, 3], RGBX: [0, 1, 2, -1], BGRA: [2, 1, 0, 3], BGRX: [2, 1, 0, -1]}[image.format];
	const data = new Uint8Array(width * height * 4);
	if (!order) { await image.copyTo(data, {format: 'RGBA', colorSpace: 'srgb'}); return data; }
	const raw = new Uint8Array(image.allocationSize()), [{offset, stride}] = await image.copyTo(raw);
	const [r, g, b, a] = order;
	for (let y = 0, to = 0; y < height; y++) for (let x = 0, from = offset + y * stride; x < width; x++, from += 4, to += 4) {
		data[to] = raw[from + r]; data[to + 1] = raw[from + g]; data[to + 2] = raw[from + b]; data[to + 3] = a < 0 ? 255 : raw[from + a];
	}
	return data;
}

function scaledRgba(bitmap) {
	checkCanvas();
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d', {willReadFrequently: true});
	context.drawImage(bitmap, 0, 0);
	const data = new Uint8Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
	canvas.width = canvas.height = 0;
	return data;
}

const OVER_LEFT = 'Over the pixels left for this call. Send it in another call.';
export async function readAnimation(bytes, type, {signal, say = () => {}, progress = () => {}, convert = false, budget = FRAME_PIXELS, longSide = 0, box = null} = {}) {
	if (typeof ImageDecoder !== 'function' || !await ImageDecoder.isTypeSupported(type).catch(() => false)) throw shown('This browser cannot read animations.');
	const decoder = new ImageDecoder({data: bytes, type, premultiplyAlpha: 'none', colorSpaceConversion: convert ? 'default' : 'none', preferAnimation: true});
	try {
		await decoder.tracks.ready; await decoder.completed;
		const track = decoder.tracks.selectedTrack, count = track?.frameCount || 0;
		if (count < 2) return null;
		const frames = [];
		let width = 0, height = 0, kept = count, resized = false;
		for (let at = 0; at < kept; at++) {
			signal?.throwIfAborted();
			say('Frame ' + (at + 1) + ' of ' + kept); progress(at / kept);
			const {image} = await decoder.decode({frameIndex: at, completeFramesOnly: true});
			let small = null;
			try {
				if (!at) {
					width = image.displayWidth; height = image.displayHeight;
					if (width * height > PIXELS) throw shown('Over ' + PIXELS / 1e6 + ' megapixels.');
					const long = Math.max(width, height);
					if (box) longSide = Math.max(1, Math.round(long * Math.min(1, box.width / width, box.height / height)));
					if (longSide > 0 && long > longSide) { resized = true; width = Math.max(1, Math.round(width * longSide / long)); height = Math.max(1, Math.round(height * longSide / long)); }
					if (width * height > budget) throw shown(OVER_LEFT);
					kept = Math.max(1, Math.min(count, FRAMES, Math.floor(budget / (width * height))));
				}
				const data = width === image.displayWidth && height === image.displayHeight ? await rgbaOf(image, width, height)
					: scaledRgba(small = await createImageBitmap(image, {resizeWidth: width, resizeHeight: height, resizeQuality: 'high'}));
				const ms = (image.duration || 0) / 1000;
				frames.push({data, duration: type === 'image/gif' && ms <= 10 ? 100 : Math.max(1, ms)});
			} finally { small?.close(); image.close(); }
		}
		const loops = Number.isFinite(track.repetitionCount) ? track.repetitionCount + 1 : 0;
		return {width, height, loops, frames, total: count, cut: kept < count, sound: false, scaled: resized};
	} finally { decoder.close(); }
}

export function videoPlan(width, height, seconds, {fps = FPS, longSide = LONG_SIDE, width: chosenWidth = 0, height: chosenHeight = 0, box = null, budget = FRAME_PIXELS} = {}) {
	const rate = Math.min(FPS, Math.max(1, fps)), span = Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : SECONDS, SECONDS);
	let size;
	if (chosenWidth > 0 && chosenHeight > 0) {
		const fit = Math.min(1, Math.sqrt(PIXELS / (chosenWidth * chosenHeight)));
		const even = value => Math.max(2, Math.floor(value * fit / 2) * 2);
		size = {width: even(chosenWidth), height: even(chosenHeight)};
	} else {
		const long = Math.max(width, height), frames = Math.ceil(span * rate);
		const boxSide = box ? Math.max(16, Math.round(long * Math.min(1, box.width / width, box.height / height))) : LONG_SIDE;
		const side = Math.min(LONG_SIDE, boxSide, Math.max(16, longSide));
		const floor = Math.min(1, Math.min(SHORT_LONG_SIDE, side) / long) ** 2 * width * height;
		const most = Math.max(floor, Math.min(Math.min(1, side / long) ** 2 * width * height, PIXEL_RATE / rate, budget / frames));
		const scale = Math.min(1, Math.sqrt(most / (width * height)));
		const even = value => Math.max(2, Math.floor(value * scale / 2) * 2);
		size = scale < 1 ? {width: even(width), height: even(height)} : {width, height};
	}
	const limit = Math.min(span, Math.floor(budget / (size.width * size.height) / rate * 10) / 10);
	return {...size, fps: rate, seconds: limit, cut: limit < (Number.isFinite(seconds) ? seconds : Infinity) - 1e-3, scaled: size.width !== width || size.height !== height};
}

const once = (target, name, signal) => new Promise((resolve, reject) => {
	if (signal?.aborted) return reject(stopped());
	const done = event => { target.removeEventListener(name, done); target.removeEventListener('error', failed); signal?.removeEventListener('abort', aborted); resolve(event); };
	const failed = () => { target.removeEventListener(name, done); signal?.removeEventListener('abort', aborted); reject(playbackFailure('This browser cannot play this video.')); };
	const aborted = () => { target.removeEventListener(name, done); target.removeEventListener('error', failed); reject(stopped()); };
	target.addEventListener(name, done); target.addEventListener('error', failed); signal?.addEventListener('abort', aborted, {once: true});
});

export async function androidVideoReader(error, signal) {
	signal?.throwIfAborted();
	if (typeof RapierParts === 'undefined' || !RapierParts.has('mediabunny')) throw error;
	await RapierParts.need('mediabunny');
	signal?.throwIfAborted();
	return globalThis._rapierMediabunnyPart;
}

export async function readVideo(file, {signal, say = () => {}, progress = () => {}, start = 0, end = Infinity, fps = FPS, longSide = LONG_SIDE, width = 0, height = 0, box = null, budget = FRAME_PIXELS} = {}) {
	const options = {signal, say, progress, start, end, fps, longSide, width, height, box, budget};
	if (width > 0 && height > 0 && (globalThis._rapierMediabunnyPart || (typeof RapierParts !== 'undefined' && RapierParts.has('mediabunny')))) {
		try {
			const reader = globalThis._rapierMediabunnyPart || await androidVideoReader(new Error('No video reader.'), signal);
			return await reader.read(file, options, videoPlan);
		} catch (error) {
			if (signal?.aborted || error?.shown) throw error;
		}
	}
	try {
		return await readVideoElement(file, options);
	} catch (error) {
		if (error.code !== 'video_playback' || signal?.aborted) throw error;
		const reader = await androidVideoReader(error, signal);
		return reader.read(file, options, videoPlan);
	}
}

async function readVideoElement(file, {signal, say, progress, start, end, fps, longSide, width = 0, height = 0, box = null, budget}) {
	if (signal?.aborted) throw stopped();
	const video = document.createElement('video'), url = URL.createObjectURL(file), bitmaps = [];
	video.muted = true; video.playsInline = true; video.preload = 'auto'; video.disablePictureInPicture = true;
	video.setAttribute('aria-hidden', 'true');
	video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1';
	document.body.append(video);
	try {
		say('Opening the video');
		if (typeof video.requestVideoFrameCallback !== 'function') throw playbackFailure('This browser cannot play this video.');
		video.src = url;
		await once(video, 'loadedmetadata', signal);
		if (!video.videoWidth || !video.videoHeight) throw playbackFailure('This file has no picture.');
		if (!Number.isFinite(video.duration)) {
			video.currentTime = 1e9;
			await once(video, 'seeked', signal);
			video.currentTime = 0;
			await once(video, 'seeked', signal);
		}
		const from = Math.max(0, Math.min(Number(start) || 0, Math.max(0, video.duration - 1e-3))), to = Math.min(video.duration, end > from ? end : video.duration);
		const length = to - from, plan = videoPlan(video.videoWidth, video.videoHeight, length, {fps, longSide, width, height, box, budget});
		if (plan.width * plan.height > budget || plan.seconds <= 0) throw shown(OVER_LEFT);
		const step = 1 / plan.fps;
		const expected = () => {
			const rate = Math.min(plan.fps, (times.length - 1) / (times.at(-1) - from));
			return Math.max(times.length, Math.round(plan.seconds * rate));
		};
		const shoot = () => createImageBitmap(video, {resizeWidth: plan.width, resizeHeight: plan.height, resizeQuality: 'high'});
		const times = [];
		let next = 0, finished = false, sound = false, attempts = 0, dropped = 0, rate = 1, presented = -1, returns = 0, returnedTo = -1;
		const droppedNow = () => video.getVideoPlaybackQuality?.().droppedVideoFrames || 0;
		if (video.readyState < 2) await once(video, 'loadeddata', signal);
		if (from > 0) { video.currentTime = from; await once(video, 'seeked', signal); }
		for (;; attempts++) {
			try { bitmaps.push(await shoot()); break; }
			catch (error) {
				if (attempts >= 3) throw playbackFailure('This video stopped playing partway.');
				video.currentTime = from; await once(video, 'seeked', signal);
			}
		}
		if (signal?.aborted) throw stopped();
		times.push(from); next = from + step; attempts = 0; dropped = droppedNow();
		await new Promise((resolve, reject) => {
			const end = () => { if (finished) return; finished = true; video.pause(); signal?.removeEventListener('abort', aborted); video.removeEventListener('ended', ended); video.removeEventListener('error', failed); };
			const ended = () => { end(); resolve(); };
			const failed = () => { end(); reject(playbackFailure('This video stopped playing partway.')); };
			const aborted = () => { end(); reject(stopped()); };
			const back = () => { video.pause(); video.addEventListener('seeked', resume, {once: true}); video.currentTime = times.at(-1); };
			const take = (_, meta) => {
				if (finished) return;
				const time = meta.mediaTime, last = times.at(-1), skipped = presented >= 0 && meta.presentedFrames - presented > 1;
				presented = meta.presentedFrames;
				const spacing = times.length >= 3 ? (last - times[0]) / (times.length - 1) : 0;
				const gap = spacing >= step * 0.9 && time - last > spacing * 1.6 && time > last;
				if ((droppedNow() > dropped || skipped || gap) && !(returnedTo === last && returns >= 3)) {
					returns = returnedTo === last ? returns + 1 : 1; returnedTo = last;
					if (rate > 1 / 8) { rate /= 2; video.playbackRate = rate; }
					presented = -1; back(); return;
				}
				if (time >= from + plan.seconds - 1e-6) { ended(); return; }
				if (time >= next - step / 4 && time > times.at(-1)) {
					video.pause();
					shoot().then(bitmap => {
						if (finished) { bitmap.close(); return; }
						bitmaps.push(bitmap); times.push(time); next = Math.max(next + step, time + step / 2); attempts = 0;
						const total = expected(); say('Frame ' + times.length + ' of ' + total); progress(Math.min(1, times.length / total));
						resume();
					}, () => {
						if (finished) return;
						if (++attempts > 3) { end(); reject(playbackFailure('This video stopped playing partway.')); return; }
						back();
					});
					return;
				}
				video.pause(); queueMicrotask(resume);
			};
			const resume = () => { if (finished) return; dropped = droppedNow(); video.requestVideoFrameCallback(take); video.play().catch(refused); };
			const refused = error => { end(); reject(error?.name === 'AbortError' && signal?.aborted ? stopped() : playbackFailure('This browser cannot play this video.')); };
			signal?.addEventListener('abort', aborted, {once: true});
			video.addEventListener('ended', ended); video.addEventListener('error', failed);
			video.requestVideoFrameCallback(take);
			video.play().catch(refused);
		});
		signal?.throwIfAborted();
		sound = (video.webkitAudioDecodedByteCount || 0) > 0 || !!video.audioTracks?.length || !!video.mozHasAudio;
		const stop = Math.min(from + plan.seconds, to, video.currentTime || to);
		checkCanvas();
		const frames = [], canvas = new OffscreenCanvas(plan.width, plan.height), context = canvas.getContext('2d', {willReadFrequently: true});
		for (let at = 0; at < bitmaps.length; at++) {
			signal?.throwIfAborted();
			const bitmap = bitmaps[at];
			bitmaps[at] = null;
			try { context.clearRect(0, 0, plan.width, plan.height); context.drawImage(bitmap, 0, 0); }
			finally { bitmap.close(); }
			const data = new Uint8Array(context.getImageData(0, 0, plan.width, plan.height).data.buffer);
			const until = at + 1 < times.length ? times[at + 1] : Math.max(stop, times[at] + step);
			frames.push({data, duration: Math.max(1, Math.round((until - times[at]) * 1e6) / 1e3)});
		}
		canvas.width = canvas.height = 0;
		return {width: plan.width, height: plan.height, loops: 0, frames, total: frames.length, cut: plan.cut, seconds: plan.seconds, sound, scaled: plan.scaled};
	} finally {
		video.pause(); video.removeAttribute('src'); video.load(); video.remove(); URL.revokeObjectURL(url);
		for (const bitmap of bitmaps) bitmap?.close();
	}
}

let line = Promise.resolve();
export function oneAtATime(work) {
	const turn = line.then(work, work);
	line = turn.catch(() => {});
	return turn;
}

const seconds = frames => frames.reduce((sum, frame) => sum + frame.duration, 0) / 1000;
export function mediaNote(row) {
	return ' · ' + row.frames + ' frames · ' + row.seconds.toFixed(1) + ' s' + (row.scaled ? ' · made ' + row.width + '×' + row.height : '') + (row.note === 'colors' ? ' · converted to sRGB' : '') +
		(row.cut ? (row.video ? ' · cut to fit this device' : ' · first ' + row.frames + ' of ' + row.total + ' frames, to fit this device') : '') + (row.sound ? ' · sound dropped' : '') + (row.size > DOCUMENT_BYTES ? ' · too large to play in a Rapier document' : '');
}

export async function convertMedia(file, bytes, kind, {mode, quality, effortFor, resultOf, signal, say = () => {}, progress = () => {}, codec, complete = async () => {}, colors = {}, budget = FRAME_PIXELS, side = 0, box = null, maxBytes = 0, mark = null}) {
	return oneAtATime(async () => {
		signal?.throwIfAborted();
		const video = kind === 'video';
		if (video) await complete();
		budget = Math.min(budget, FRAME_PIXELS);
		const read = video ? await readVideo(file, {signal, say, progress, budget, ...side > 0 && {longSide: side}, ...box && {box}})
			: await readAnimation(bytes, kind, {signal, say, progress, convert: !!colors.browser || !!mark, budget, longSide: side, box});
		if (!read) return null;
		if (mark) for (const frame of read.frames) await mark({data: frame.data, width: read.width, height: read.height});
		if (!video) await complete();
		const {width, height, loops, frames} = read, count = frames.length, length = seconds(frames), lossless = mode === 'lossless';
		say('Making the file'); progress(0);
		const effort = effortFor(width * height * Math.min(count, 4));
		const {browser, ...declared} = mark ? {} : colors;
		const encode = (at, copy) => codec('encode', {width, height, loops, frames: copy ? frames.map(frame => ({...frame, data: frame.data.slice()})) : frames, ...declared},
			at === 100 ? {fidelity: 'exact', effort} : {fidelity: {quality: at}, effort}, {signal, progress: value => { say('Making frame ' + Math.min(count, Math.max(1, Math.ceil(value * count))) + ' of ' + count); progress(value); }});
		let at = lossless ? 100 : quality, madeRes = resultOf(await encode(at, maxBytes > 0));
		if (maxBytes > 0 && madeRes.size > maxBytes) {
			let low = 0, high = at, bestRes = null;
			while (high - low > 1) {
				const middle = Math.floor((low + high) / 2), triedRes = resultOf(await encode(middle, true));
				if (triedRes.size <= maxBytes) { low = middle; bestRes = triedRes; } else high = middle;
			}
			if (!bestRes) throw shown('Cannot fit under ' + (maxBytes >= 1e6 ? maxBytes / 1e6 + ' MB' : maxBytes / 1e3 + ' KB') + '.');
			madeRes = bestRes; at = low;
		}
		frames.length = 0;
		return {...madeRes, before: file.size, exact: false, jpeg: false, mode: at === 100 ? 'lossless' : mode, quality: at, fallback: false, refused: false, note: colors.browser && !mark ? 'colors' : '', width, height,
			frames: count, total: read.total, seconds: length, cut: read.cut, sound: read.sound, scaled: read.scaled, video};
	});
}
