// SPDX-License-Identifier: AGPL-3.0-only
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {PICTURE_EDGE} from './limits.mjs';
import {inspectJPEGXL} from './header.mjs';
import {inspectRaster} from './raster.mjs';
import {readJXL, jxlRefused, codestreamComplete} from './jxl-native.mjs';
import {svgDataURL} from '../spec/md-assets.mjs';

const png = createPaintPNGCodec(), JXL = 'data:image/jxl;base64,', PNG = 'data:image/png;base64,';

export async function withSVGImage(svg, consume, {signal} = {}) {
	signal?.throwIfAborted();
	const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'})), image = new Image();
	let aborted;
	try {
		image.src = url;
		const decoded = image.decode();
		await (signal ? Promise.race([decoded, new Promise((_, reject) => {
			aborted = () => reject(signal.reason || new DOMException('Canceled', 'AbortError'));
			signal.addEventListener('abort', aborted, {once: true});
			if (signal.aborted) aborted();
		})]) : decoded);
		signal?.throwIfAborted();
		return await consume(image);
	} finally {
		if (aborted) signal.removeEventListener('abort', aborted);
		image.removeAttribute('src'); URL.revokeObjectURL(url);
	}
}
export function rasterizeSVG(svg, width, height, options = {}) {
	return withSVGImage(svg, image => {
		const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
		try { canvas.getContext('2d', {willReadFrequently: true}).drawImage(image, 0, 0, width, height); return canvas; }
		catch (error) { canvas.width = 0; throw error; }
	}, options);
}

function paintPNGWork(makePNG) {
	const codec = makePNG();
	globalThis.onmessage = async ({data: {operation, value}}) => {
		try {
			const result = await (operation === 'encode' ? codec.verifiedBytes(value) : operation === 'deflate'
				? new Response(new ReadableStream({start(c) { c.enqueue(value); c.close(); }}).pipeThrough(new CompressionStream('deflate'))).arrayBuffer().then(bytes => new Uint8Array(bytes)) : codec.decode(value));
			globalThis.postMessage({result}, result ? [operation === 'decode' ? result.data.buffer : result.buffer] : []);
		} catch (error) { globalThis.postMessage({error: String(error.message || error)}); }
	};
}
async function paintPNGJob(operation, value, signal) {
	signal?.throwIfAborted();
	if (typeof Worker !== 'function') {
		if (operation === 'deflate') throw new Error('Paper compression worker unavailable');
		return operation === 'encode' ? png.verifiedBytes(value) : png.decode(value);
	}
	const url = URL.createObjectURL(new Blob(['(' + paintPNGWork.toString() + ')(' + createPaintPNGCodec.toString() + ');'], {type: 'text/javascript'}));
	let worker, abort;
	try {
		worker = new Worker(url);
		return await new Promise((resolve, reject) => {
			abort = () => reject(signal.reason || new DOMException('Canceled', 'AbortError'));
			signal?.addEventListener('abort', abort, {once: true});
			worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data.result);
			worker.onerror = event => reject(new Error(event.message || 'Painting encoder failed'));
			worker.postMessage({operation, value}, operation === 'encode' ? [value.data.buffer] : operation === 'deflate' ? [value.buffer] : []);
			if (signal?.aborted) abort();
		});
	} finally { signal?.removeEventListener('abort', abort); worker?.terminate(); URL.revokeObjectURL(url); }
}
export function deflateOwnedPaintBytes(bytes, {signal} = {}) { return paintPNGJob('deflate', bytes, signal); }
export function encodeOwnedPaintPNG(pixels, {signal} = {}) { return paintPNGJob('encode', pixels, signal); }
let hostedDecoder = null;
const check = signal => { if (signal?.aborted) { const error = new Error('Painting canceled'); error.name = 'AbortError'; throw error; } };
export function configurePaintRasterDecoder(decoder) {
	if (decoder !== null && typeof decoder !== 'function') throw new TypeError('A paint raster decoder must be a function');
	hostedDecoder = decoder;
}
function base64Bytes(raster) {
	const binary = atob(raster.slice(raster.indexOf(',') + 1)), bytes = new Uint8Array(binary.length);
	for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
	return bytes;
}
function isPngBytes(bytes) {
	return bytes instanceof Uint8Array && bytes.length >= 8 &&
		bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}
function isJxlBytes(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.length < 2) return false;
	if (bytes[0] === 0xff && bytes[1] === 0x0a) return true;
	return bytes.length >= 12 && [0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10].every((b, i) => bytes[i] === b);
}
function bytesDataURL(mime, bytes) {
	let binary = '';
	for (let at = 0; at < bytes.length; at += 32768) binary += String.fromCharCode(...bytes.subarray(at, at + 32768));
	return 'data:' + mime + ';base64,' + btoa(binary);
}
export function unwrapPaintSVGEnvelope(raster) {
	if (typeof raster !== 'string') return raster;
	let text = null;
	if (/^data:image\/svg\+xml,/i.test(raster)) {
		try { text = decodeURIComponent(raster.slice(19)); } catch (_) { return null; }
	} else if (/^data:image\/svg\+xml;[^,]*base64,/i.test(raster)) {
		try { text = new TextDecoder('utf-8', {fatal: true}).decode(base64Bytes(raster)); } catch (_) { return null; }
	} else if (/^data:image\/svg\+xml;/i.test(raster)) {
		const comma = raster.indexOf(',');
		if (comma < 0) return null;
		try { text = decodeURIComponent(raster.slice(comma + 1)); } catch (_) { return null; }
	} else if (/^\s*<svg\b/i.test(raster)) text = raster;
	else return raster;
	const match = /<image\b(?:[^<>"']|"[^"]*"|'[^']*')*?\b(?:xlink:)?href\s*=\s*(?:"(data:image\/(?:jxl|png);base64,[^"]+)"|'(data:image\/(?:jxl|png);base64,[^']+)')(?:[^<>"']|"[^"]*"|'[^']*')*\/?>/i.exec(text);
	return match ? (match[1] || match[2]) : null;
}
export function paintSVGEnvelope(raster, width, height) {
	let href = raster, bytes = null;
	if (raster instanceof Uint8Array) {
		bytes = raster;
		href = bytesDataURL(isPngBytes(bytes) ? 'image/png' : 'image/jxl', bytes);
	} else if (typeof raster === 'string') {
		href = unwrapPaintSVGEnvelope(raster);
	}
	if (typeof href !== 'string' || (!href.startsWith(JXL) && !href.startsWith(PNG))) throw new Error('Invalid painting raster');
	let w = width, h = height;
	if (w == null || h == null) {
		bytes ||= base64Bytes(href);
		const info = href.startsWith(JXL) ? inspectJPEGXL(bytes) : inspectRaster(bytes);
		w = info.width; h = info.height;
	}
	if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w > PICTURE_EDGE || h > PICTURE_EDGE || w * h > 12000000)
		throw new Error('Painting raster exceeds its pixel budget');
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
		'<image data-rapier-paint="layer" width="' + w + '" height="' + h + '" href="' + href + '"/></svg>';
	return svgDataURL(new TextEncoder().encode(svg));
}
function jxlInfo(bytes) {
	let info;
	try { info = inspectJPEGXL(bytes); } catch (error) { throw ['JXL_SIGNATURE', 'JXL_CONTAINER', 'JXL_INPUT', 'JXL_DECODE'].includes(error?.code) ? Object.assign(damaged(), {cause: error}) : error; }
	if (info.width > PICTURE_EDGE || info.height > PICTURE_EDGE || info.width * info.height > 12000000) throw new Error('Painting raster exceeds its pixel budget');
	return {bytes, info};
}
function jxlBytes(raster, bytes) {
	if (raster instanceof Uint8Array) {
		if (raster.byteLength > 18 * 1024 * 1024) throw new Error('Painting raster exceeds its byte budget');
		return isPngBytes(raster) ? null : jxlInfo(raster);
	}
	if (typeof raster !== 'string' || !raster.startsWith(JXL)) return null;
	if (raster.length > 24 * 1024 * 1024) throw new Error('Painting raster exceeds its byte budget');
	return jxlInfo(bytes || base64Bytes(raster));
}
const damaged = () => Object.assign(new Error('Damaged painting JPEG XL'), {code: 'paint_raster_damaged'});
const unavailable = cause => Object.assign(new Error('This browser cannot verify this painting JPEG XL.'), {code: 'paint_raster_decoder_unavailable', cause});
async function readNative(read, signal) {
	check(signal);
	let got;
	try { got = await readJXL(read.bytes, {signal}); }
	catch (error) { check(signal); if (error?.name === 'AbortError') throw error; throw jxlRefused(error) ? Object.assign(damaged(), {refusal: true}) : unavailable(error); }
	check(signal);
	if (got?.whole === false || !got?.whole && codestreamComplete(read.bytes) === false) throw damaged();
	return got;
}
export async function decodeNativePaintJXL(raster, {signal} = {}) {
	check(signal);
	const unwrapped = typeof raster === 'string' ? unwrapPaintSVGEnvelope(raster) : raster;
	if (unwrapped instanceof Uint8Array) {
		if (isPngBytes(unwrapped)) return null;
	} else if (typeof unwrapped !== 'string' || !unwrapped.startsWith(JXL)) return null;
	const read = await readPaintRaster(unwrapped, signal);
	if (!read?.whole) throw unavailable();
	return read.pixels;
}
async function readPaintRaster(raster, signal, bytes) {
	check(signal);
	const unwrapped = typeof raster === 'string' ? unwrapPaintSVGEnvelope(raster) : raster;
	if (unwrapped instanceof Uint8Array) {
		if (isPngBytes(unwrapped)) { const pixels = await paintPNGJob('decode', unwrapped, signal); check(signal); return pixels && {pixels, whole: true}; }
	} else {
		if (typeof unwrapped !== 'string') return null;
		if (unwrapped.startsWith(PNG)) { const pixels = await paintPNGJob('decode', bytes || unwrapped, signal); check(signal); return pixels && {pixels, whole: true}; }
	}
	const read = jxlBytes(unwrapped, bytes); if (!read) return null;
	let got = null, failed = null;
	try { got = await readNative(read, signal); }
	catch (error) { if (!hostedDecoder || !(error?.refusal || error?.code === 'paint_raster_decoder_unavailable')) throw error; failed = error; }
	if (!got?.whole && hostedDecoder) {
		const pixels = await hostedDecoder(read.bytes, {signal}).catch(error => { if (error?.code !== 'paint_raster_decoder_unavailable') throw error; return null; });
		check(signal);
		if (pixels) { got = {pixels, whole: true}; failed = null; }
	}
	if (failed) throw failed;
	return got && shaped(got, read);
}
function shaped(got, read) {
	const pixels = got.pixels;
	if (pixels.width !== read.info.width || pixels.height !== read.info.height || !(pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray) || pixels.data.length !== pixels.width * pixels.height * 4) throw new Error('The paint decoder returned a different raster');
	return got;
}
export async function portablePaintPNG(raster, {signal} = {}) {
	const read = await readPaintRaster(raster, signal);
	if (!read?.whole) return null;
	const url = await png.compressed(read.pixels);
	check(signal);
	return url;
}
export async function decodePaintRaster(raster, {signal} = {}) {
	const read = await readPaintRaster(raster, signal);
	return read?.whole ? read.pixels : null;
}

export async function validatePaintRaster(raster, {signal, nativeRead} = {}) {
	check(signal);
	const unwrapped = typeof raster === 'string' ? unwrapPaintSVGEnvelope(raster) : raster;
	let bytes, jxl;
	if (unwrapped instanceof Uint8Array) {
		bytes = unwrapped;
		jxl = isJxlBytes(bytes);
		if (!jxl && !isPngBytes(bytes)) throw new Error('Invalid painting raster');
	} else {
		if (typeof unwrapped !== 'string' || !/^data:image\/(?:png|jxl);base64,/.test(unwrapped)) throw new Error('Invalid painting raster');
		bytes = base64Bytes(unwrapped);
		jxl = unwrapped.startsWith(JXL);
	}
	const info = jxl ? inspectJPEGXL(bytes) : inspectRaster(bytes);
	let read = null;
	try { read = info.width * info.height <= png.pixelLimit ? await readPaintRaster(unwrapped, signal, bytes) : null; }
	catch (error) { if (error?.code !== 'paint_raster_decoder_unavailable') throw error; }
	check(signal);
	if (read?.whole) return true;
	if (typeof nativeRead === 'function') {
		const url = typeof unwrapped === 'string' ? unwrapped : bytesDataURL(jxl ? 'image/jxl' : 'image/png', bytes);
		const valid = await nativeRead(url, {signal});
		check(signal);
		if (valid === true) return true;
	}
	throw Object.assign(new Error('This host cannot fully decode this painting raster.'), {code: 'paint_raster_decoder_unavailable'});
}


export function createPaintRecompressor({signal, encode} = {}) {
	signal?.throwIfAborted();
	if (typeof Worker !== 'function') return null;
	const url = URL.createObjectURL(new Blob(['(' + paintRecompressionWorker.toString() + ')(' + createPaintPNGCodec.toString() + ');'], {type: 'text/javascript'}));
	let worker, pending = null, serial = 0, megapixels = 12, closed = false;
	const close = (error = new DOMException('Painting canceled', 'AbortError')) => {
		if (closed) return;
		closed = true; signal?.removeEventListener('abort', abort);
		worker?.terminate(); URL.revokeObjectURL(url);
		if (pending) { const held = pending; pending = null; clearTimeout(held.timer); held.reject(error); }
	};
	const abort = () => close(signal.reason || new DOMException('Painting canceled', 'AbortError'));
	try {
		worker = new Worker(url);
		signal?.addEventListener('abort', abort, {once: true});
		worker.onmessage = ({data}) => {
			if (!pending || data?.id !== pending.id) return;
			const held = pending; pending = null; clearTimeout(held.timer);
			if (data.ok) held.resolve(data); else { const error = new Error(data.error || 'Painting verification failed'); held.reject(error); close(error); }
		};
		worker.onerror = event => { event.preventDefault(); close(new Error(event.message || 'Painting verifier failed')); };
		worker.onmessageerror = () => close(new Error('Painting verifier returned unreadable data'));
	} catch (error) { close(error); throw error; }
	const request = (operation, data, transfer = []) => new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		if (closed) throw new DOMException('Painting canceled', 'AbortError');
		const id = ++serial, timer = setTimeout(() => close(new Error('Painting verification took too long')), 45000 + megapixels * 15000);
		pending = {id, resolve, reject, timer};
		try { worker.postMessage({...data, id, operation}, transfer); } catch (error) { close(error); }
	});
	return {close, async recompress(raster, source) {
		const {pixels} = await request('open', {raster, ...source});
		if (!pixels) return null;
		megapixels = Math.ceil(pixels.width * pixels.height / 1e6);
		signal?.throwIfAborted();
		const bytes = await encode({width: pixels.width, height: pixels.height, data: pixels.data}, {fidelity: 'exact', effort: 7}, {signal, optional: true});
		signal?.throwIfAborted();
		return (await request('check', {bytes}, [bytes.buffer])).raster;
	}};
}

export function paintRecompressionWorker(makePNG) {
	const png = makePNG();
	let original = null, fastBytes = 0;
	const bytesOf = raster => {
		const encoded = raster.slice(raster.indexOf(',') + 1), binary = atob(encoded), bytes = new Uint8Array(binary.length);
		for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
		return bytes;
	};
	const same = pixels => {
		if (!pixels || !original || pixels.width !== original.width || pixels.height !== original.height || pixels.data.length !== original.data.length) return false;
		for (let at = 0; at < original.data.length; at++) if (pixels.data[at] !== original.data[at]) return false;
		return true;
	};
	async function read(bytes) {
		if (typeof ImageDecoder !== 'function' || !await ImageDecoder.isTypeSupported('image/jxl')) return null;
		const decoder = new ImageDecoder({data: bytes, type: 'image/jxl', premultiplyAlpha: 'none', preferAnimation: false});
		try {
			const result = await decoder.decode({frameIndex: 0, completeFramesOnly: true}), image = result.image;
			try {
				const width = image.displayWidth, height = image.displayHeight, format = image.format, colour = image.colorSpace;
				if (!result.complete || !decoder.complete || decoder.tracks.selectedTrack?.frameCount !== 1 ||
					width !== original.width || height !== original.height || image.codedWidth !== width || image.codedHeight !== height ||
					!['RGBA', 'RGBX', 'BGRA', 'BGRX'].includes(format) || colour?.primaries !== 'bt709' ||
					colour.transfer !== 'iec61966-2-1' || colour.matrix !== 'rgb' || colour.fullRange !== true) return null;
				const rect = image.visibleRect;
				if (!rect || rect.x !== 0 || rect.y !== 0 || rect.width !== width || rect.height !== height) return null;
				const data = new Uint8Array(width * height * 4);
				await image.copyTo(data, {rect: {x: 0, y: 0, width, height}, layout: [{offset: 0, stride: width * 4}]});
				if (format[0] === 'B') for (let at = 0; at < data.length; at += 4) { const blue = data[at]; data[at] = data[at + 2]; data[at + 2] = blue; }
				if (format[3] === 'X') for (let at = 3; at < data.length; at += 4) data[at] = 255;
				return {width, height, data};
			} finally { image.close(); }
		} finally { decoder.close(); }
	}
	globalThis.onmessage = async ({data: message}) => {
		try {
			if (message.operation === 'open') {
				original = null;
				if (typeof message.raster !== 'string' || !message.raster.startsWith('data:image/jxl;base64,') ||
					typeof message.source !== 'string' || !png.isOwn(message.source)) throw new Error('No exact painting source');
				const pixels = await png.decode(message.source), box = message.box;
				if (!pixels) throw new Error('No exact painting source');
				if (box) {
					if (![box.x0, box.y0, box.x1, box.y1].every(Number.isSafeInteger) || box.x0 < 0 || box.y0 < 0 ||
						box.x1 < box.x0 || box.y1 < box.y0 || box.x1 >= pixels.width || box.y1 >= pixels.height) throw new Error('Invalid painting source bounds');
					const width = box.x1 - box.x0 + 1, height = box.y1 - box.y0 + 1, data = new Uint8Array(width * height * 4);
					for (let y = 0; y < height; y++) data.set(pixels.data.subarray(((box.y0 + y) * pixels.width + box.x0) * 4, ((box.y0 + y) * pixels.width + box.x1 + 1) * 4), y * width * 4);
					original = {width, height, data};
				} else original = pixels;
				const bytes = bytesOf(message.raster); fastBytes = bytes.length;
				const decoded = await read(bytes);
				if (!same(decoded)) { original = null; globalThis.postMessage({id: message.id, ok: true, pixels: null}); return; }
				globalThis.postMessage({id: message.id, ok: true, pixels: decoded}, [decoded.data.buffer]);
			} else if (message.operation === 'check') {
				const bytes = message.bytes;
				let raster = null;
				if (original && bytes instanceof Uint8Array && bytes.length < fastBytes && same(await read(bytes))) {
					let binary = '';
					for (let at = 0; at < bytes.length; at += 16384) binary += String.fromCharCode(...bytes.subarray(at, at + 16384));
					raster = 'data:image/jxl;base64,' + btoa(binary);
				}
				original = null;
				globalThis.postMessage({id: message.id, ok: true, raster});
			} else throw new Error('Unknown painting verification request');
		} catch (error) { original = null; globalThis.postMessage({id: message.id, ok: false, error: String(error?.message || error)}); }
	};
}
