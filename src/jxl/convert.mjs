// SPDX-License-Identifier: AGPL-3.0-only
import {dosDateTime, localHeader, centralHeader, endRecord} from '../notes/zip-records.mjs';
import {crc32} from '../images/crc32.mjs';
import {readPng, isPng} from './png.mjs';
import {embeddedProfile, avifColors, displayP3Profile, isSrgbProfile} from './profile.mjs';
import {mediaKind, convertMedia, mediaNote as framesNote} from './frames.mjs';
import {classify} from './classify.mjs';
import {readPicture} from './readers.mjs';
import {readJXL} from '../images/jxl-native.mjs';
import {profileChunk, writePng} from '../images/png-write.mjs';
import {isHeic, parseHeicMeta, heicCicp} from '../images/heic-head.mjs';
import {jpegWithoutPlace} from './place.mjs';
import {gainMapOf} from './gain-map.mjs';
import {jpegWithoutMetadata, withoutLocation, metadataOf, metadataBytes, withMetadata, unpackedMetadata, pngColors, LINEAR, withPngMetadata} from './meta.mjs';
import {isDng, toJxlDng, rawOf} from './dng.mjs';
import {cameraDng} from './raw.mjs';
import {unpackRaw} from '../images/raw.mjs';
export {toJxlDng, rawOf, jpegWithoutMetadata, withoutLocation, withPngMetadata, metadataOf, withMetadata, unpackedMetadata, embeddedProfile, isSrgbProfile};
import {QUALITY, qualityOf, clearlySmaller, NAMES, ADVANCED, limitOf, EFFORT, STILL_EFFORT, SLOW_WORDS, effortOf, RAW_EFFORT} from './choices.mjs';
import {formatOf, formatNamed, opened, acceptOf} from './formats.mjs';
export {formatOf, formatNamed, opened, acceptOf};
import {pictureBroken, scanBroken} from '../images/whole-picture.mjs';
export {pictureBroken};
import {PIXELS, LARGE_PIXELS, RECOMMENDED_SIDE, exhausted, isLargePhoto, recommendedSize, pixelsOf, lossyPng, cropPixels, cropKey} from './large-photo.mjs';
export {QUALITY, qualityOf, NAMES, ADVANCED, limitOf, EFFORT, STILL_EFFORT, SLOW_WORDS, effortOf};
export {createPicture} from './preview.mjs';
import {hdrShareCopies, hdrToSrgb} from './ultra-hdr.mjs';
export {hdrShareCopies, hdrToSrgb};
export {PIXELS, LARGE_PIXELS, RECOMMENDED_SIDE, exhausted, isLargePhoto, recommendedSize, pixelsOf, cropKey};

export const CARRY_BYTES = 256 * 1024 * 1024;
export const bytesWords = bytes => bytes >= 1e6 ? Number((bytes / 1e6).toFixed(2)) + ' MB' : Number((bytes / 1e3).toFixed(1)) + ' KB';
export const percentSaved = ({size, before}) => { const saved = (1 - size / before) * 100; return saved > 0 ? Math.floor(saved) : Math.round(saved); };
export const sizeWords = bytes => bytes < 1e3 ? bytes + ' B' : bytes < 1e6 ? (bytes / 1e3).toFixed(bytes < 1e4 ? 1 : 0) + ' KB' : bytes < 1e9 ? (bytes / 1e6).toFixed(bytes < 1e7 ? 2 : 1) + ' MB' : (bytes / 1e9).toFixed(2) + ' GB';
export const ZIP_BYTES = 1024 * 1024 * 1024, ZIP_ENTRIES = 60000;

export const LINKS = Object.freeze([['rapier-jxl on GitHub', 'https://github.com/jackskip22/rapier-jxl'], ['jpegxl on npm', 'https://www.npmjs.com/package/jpegxl'], ['SnapDOM JPEG XL plugin', 'https://snapdom.dev/plugins/jxl/'], ['EmDash JPEG XL Image Optimizer plugin', 'https://plugins.emdashcms.com/plugins/@rapier.website/jxl']]);
export const LOCAL_NOTE = Object.freeze(['Runs locally on your device, no uploads.']);
export const COMPARE = Object.freeze({
	title: 'What is rapier-jxl?',
	lines: Object.freeze([
		'This page turns your images, GIFs and videos into JPEG XL files that are smaller and don\'t lose quality.',
		'It runs on your device, nothing is uploaded.',
		'rapier-jxl keeps text exact inside a picture while still compressing the photos around it.',
		'With lossless, a JPEG becomes a smaller JPEG XL that restores the original exactly.',
		'It keeps HDR, transparency and metadata, and turns videos and GIFs into animated JPEG XL.',
		'At the same look, efforts 7 to 9 make files about 5 to 11% smaller than libjxl 0.13.0. Lossless effort 10 makes files about 1.3% smaller than libjxl\'s effort 11, about 15 times faster.']),
	basis: 'Measured on 81 photos from quality 90 to 98 with SSIMULACRA 2 and ColorVideoVDP.'});
export const SCENE = Object.freeze({
	title: 'Save a 3D scene',
	note: 'A WebGL scene saved as JPEG XL while it keeps drawing, on this device.',
	missing: 'The scene could not load. Reload the page and try again.'});
export const EXAMPLE = Object.freeze({
	part: 'jxlexample', global: 'RapierJxlExample',
	title: 'Animated JPEG XL:',
	alt: 'Earth from the International Space Station, animated JPEG XL',
	credit: 'Earth from the International Space Station. NASA, public domain.',
	missing: 'The example could not load. Reload the page and try again.'});
export const CLIP = Object.freeze({
	part: 'jxlclip', global: 'RapierJxlClip',
	title: 'Animated JPEG XL:',
	alt: 'A chimpanzee driving a watermelon train, animated JPEG XL',
	caption: 'GIF 4.0 MB · JPEG XL 510 KB',
	local: false,
	credit: '',
	missing: 'The clip could not load. Reload the page and try again.'});
export const BIG = Object.freeze({
	part: 'jxlbig', global: 'RapierJxlBig', id: 'rapier-jxl-big',
	title: 'Watch a big JXL image load progressively:',
	button: 'Load big JXL image',
	alt: 'Earth from Apollo 17, a progressive JPEG XL',
	width: 4579, height: 4579, plain: 706476, rate: 51200,
	focus: Object.freeze([2500, 2050]), zoom: Object.freeze([600, 700]),
	about: Object.freeze([
		'A progressive JPEG XL stores a small whole picture first, at 1:8 of each side, then passes that add detail.',
		'A browser can show each pass as its bytes arrive, so the picture appears long before its last byte.',
		'This file is 729 KB and 4579 × 4579 pixels (21 megapixels). Here it arrives at 50 KB a second, so you can watch: the 1:8 pass shows after 181 KB, the 1:4 pass after 359 KB.',
		'Made without passes, the same picture is 690 KB: the passes add 6%.',
		'Where a browser cannot show JPEG XL, this page decodes each pass with rapier-jxl.',
		'Earth from Apollo 17. NASA, public domain.']),
	missing: 'The picture could not load. Reload the page and try again.'});
export const ABOUT = Object.freeze([
	'rapier-jxl is the JPEG XL encoder inside Rapier: JavaScript and WebAssembly, WebGPU at high efforts, MIT licensed, no dependencies.',
	'Rapier is a single HTML file that works offline, free and open source.',
	'It encodes lossless and lossy pictures, carries a JPEG exactly with lossless, and keeps alpha and HDR.',
	'Quality: High looks like the original at normal size. Very high is hard to tell from it even zoomed in, for larger files. Lossless keeps every pixel exactly.',
	'In your own site or app: npm install jpegxl, then import {encode} from "jpegxl/upload". Read the JPEG XL bytes from (await encode(file)).bytes.']);

export const mediaNote = framesNote;

const REFUSALS = Object.freeze({
	JXL_SIZE: 'The result is larger than the encoder can write.',
	JXL_FRAMING: 'Its frames cannot be written as one animation.',
	JXL_UNAVAILABLE: 'This copy of Rapier cannot make this file.',
	JXL_RECONSTRUCTION: 'Its JPEG data cannot be carried.',
	JXL_JPEG: 'Its JPEG data cannot be carried.',
	JXL_INPUT: 'Its pixels did not reach the encoder whole. Try it again.',
	JXL_RGBA: 'Its pixels did not reach the encoder whole. Try it again.',
	JXL_OPTIONS: 'The encoder did not take this quality. Choose another and try again.',
	JXL_OPERATION: 'This copy of Rapier asked its encoder for something it cannot do. Reload Rapier and try again.',
	JXL_THREAD_REQUIRED: 'The encoder could not start in the background. Reload Rapier and try again.',
	JXL_INITIALIZE: 'The encoder could not start. Reload Rapier and try again.',
	JXL_WORKER: 'The encoder stopped partway. Try it again.',
	JXL_CODEC: 'The encoder failed on this file. Try it again, or choose lossless.',
	JXL_ENCODE: 'The encoder failed while writing it. Try it again, or choose lossless.',
	JXL_BUSY: 'The encoder was busy. Try it again in a moment.',
	JXL_ABORTED: 'Canceled',
});
export function refusal(error, file) {
	if (error?.shown || error?.code === 'JXL_DIMENSIONS') return error.message;
	const over = file && (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name || '')) && file.size > CARRY_BYTES ? 'Over ' + CARRY_BYTES / 1048576 + ' MB, so made from its pixels. ' : '';
	const code = typeof error?.code === 'string' && /^JXL_[A-Z_]+$/.test(error.code) ? error.code : '';
	if (code && !REFUSALS[code]) console.warn('JPEG XL refusal', code, error?.message);
	if (code) return over + (REFUSALS[code] || 'The encoder could not make this file. Try it again.');
	if (/^Image (processing took too long|worker)/.test(String(error?.message || ''))) { console.warn('JPEG XL worker', error.message); return over + 'The encoder stopped partway. Try it again.'; }
	return 'This picture cannot be read or converted.';
}

const DROPS = '(hover: hover) and (pointer: fine)';
export const pickWords = () => globalThis.matchMedia?.(DROPS).matches ? 'Choose/drop files' : 'Choose files';
export function pickLabel(span) {
	span.textContent = pickWords();
	globalThis.matchMedia?.(DROPS).addEventListener('change', () => { if (span.isConnected) span.textContent = pickWords(); });
	return span;
}

export function liftToLabel(seek, level, label) {
	seek.addEventListener('pointerdown', () => {
		const at = level.getBoundingClientRect(), to = label.getBoundingClientRect();
		seek.style.setProperty('--rapier-effort-lift', Math.round(to.bottom - at.bottom) + 'px');
	}, true);
}

export const SHOW_REFUSED = 'This browser cannot show JPEG XL.';
export function showMade(blob, cls, alt) {
	const url = URL.createObjectURL(blob), image = document.createElement('img'), shown = {node: image, end: () => URL.revokeObjectURL(url)};
	image.className = cls; image.alt = alt; image.decoding = 'async';
	image.addEventListener('error', () => {
		const words = document.createElement('p');
		words.className = 'rapier-jxl-view__note ' + cls; words.textContent = SHOW_REFUSED;
		image.replaceWith(words); shown.node = words;
	}, {once: true});
	image.src = url;
	return shown;
}

export function pastedFiles(clipboard) {
	const direct = [...clipboard?.files || []];
	const list = direct.length ? direct : [...clipboard?.items || []].filter(item => item?.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
	return list.filter(file => /^(image|video)\//.test(file.type) || formatNamed(file.name || ''));
}

export const kindOf = bytes => ({jpeg: 'jpeg', png: 'png', jxl: 'jxl', exr: 'hdr', hdr: 'hdr'})[formatOf(bytes)?.id] ?? 'other';

export function outputName(name, taken = new Set(), ext = '.jxl') {
	const whole = String(name || ''), own = whole.toLowerCase().endsWith(ext.toLowerCase()) ? whole.slice(0, -ext.length) : whole.replace(/\.[a-z][a-z0-9]{0,4}$/i, '');
	const base = own.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim().replace(/^[.\s]+|[.\s]+$/g, '') || 'picture';
	let out = base + ext, n = 2;
	while (taken.has(out.toLowerCase())) out = base + '-' + n++ + ext;
	taken.add(out.toLowerCase());
	return out;
}

export const isStill = file => !/^video\//.test(file.type || '') && !['jxl', 'gif', 'svg', 'dng', 'camraw'].includes(formatNamed(file.name || '')?.id) && !/^video\//.test(formatNamed(file.name || '')?.type || '');

export function zipSeries(results, {now = Date.now()} = {}) {
	const enc = new TextEncoder(), fallback = dosDateTime(now), zips = [];
	let open = null;
	const close = () => {
		if (!open) return;
		const size = open.central.reduce((sum, part) => sum + part.length, 0);
		zips.push({blob: new Blob([...open.parts, ...open.central, endRecord(open.count, size, open.offset, 0)], {type: 'application/zip'}), count: open.count});
		open = null;
	};
	for (const {name, blob, crc, size, mtime} of results) {
		const {date, time} = mtime > 0 ? dosDateTime(mtime) : fallback;
		const nameBytes = enc.encode(name), file = {nameBytes, size, crc, date, time};
		const need = 30 + nameBytes.length + size + 46 + nameBytes.length;
		if (open && (open.offset + open.centralSize + need > ZIP_BYTES || open.count >= ZIP_ENTRIES)) close();
		open ||= {parts: [], central: [], centralSize: 0, offset: 0, count: 0};
		const head = localHeader(file), entry = centralHeader(file, open.offset);
		open.parts.push(head, nameBytes, blob); open.central.push(entry, nameBytes);
		open.offset += head.length + nameBytes.length + size; open.centralSize += entry.length + nameBytes.length; open.count++;
	}
	close();
	return zips;
}

export function resultOf(bytes, type = 'image/jxl') {
	let crc = 0;
	for (let at = 0; at < bytes.length; at += 65536) crc = crc32(bytes.subarray(at, at + 65536), crc);
	return {blob: new Blob([bytes], {type}), crc: crc >>> 0, size: bytes.length};
}

const carriesJpeg = bytes => { try { return !!globalThis.RapierImageAssets.inspectJPEGXL(bytes.subarray(0, Math.min(bytes.length, 4 << 20)), true).reconstruction; } catch (_) { return false; } };

async function convertBack(bytes, {location = true, strip = false, complete, signal, say, progress, codec}) {
	const assets = globalThis.RapierImageAssets, before = bytes.length;
	let info = null;
	try { info = assets.inspectJPEGXL(bytes.subarray(0, Math.min(bytes.length, 4 << 20)), true); } catch (_) {}
	if (info?.reconstruction) {
		say('Restoring the JPEG');
		try {
			const restored = await codec('restore', bytes.slice(), {}, {signal, progress});
			const clean = strip ? jpegWithoutMetadata(restored) : location ? {bytes: restored, removed: false} : jpegWithoutPlace(restored);
			if (clean) return {...resultOf(clean.bytes, 'image/jpeg'), before, back: 'jpeg', ext: '.jpg', width: info.width, height: info.height, ...(clean.removed && {located: true})};
		} catch (error) { if (error?.name === 'AbortError' || exhausted(error)) throw error; }
	}
	say('Reading the picture'); progress(0);
	let rawPng = null, outW = 0, outH = 0;
	if (info?.deep) try {
		await complete?.();
		const read = colorSpace => codec('decode', bytes.slice(), {format: 'uint16', colorSpace, unpremultiplyAlpha: true, maxPixels: PIXELS}, {signal, progress});
		let pixels = await read('original'), colors = await pngColors(pixels);
		if (!colors) { pixels = null; pixels = await read('srgb'); colors = await pngColors({colorSpace: 'srgb', transferFunction: 'srgb'}); }
		signal?.throwIfAborted();
		say('Making the file');
		outW = pixels.width; outH = pixels.height;
		rawPng = await writePng(pixels, colors);
	} catch (error) { if (error?.name === 'AbortError' || exhausted(error)) throw error; }
	if (!rawPng && !info?.alpha && await globalThis.RapierEmbeddedImages.whenJxlDisplayKnown?.() === true) {
		let canvas = null, bitmap = null;
		try {
			bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/jxl'}));
			outW = bitmap.width; outH = bitmap.height;
			canvas = new OffscreenCanvas(outW, outH);
			canvas.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close(); bitmap = null;
			signal?.throwIfAborted();
			say('Making the file');
			const blob = await canvas.convertToBlob({type: 'image/png'});
			rawPng = await blob.bytes();
		} catch (error) { if (error?.name === 'AbortError' || exhausted(error)) throw error; }
		finally { bitmap?.close(); if (canvas) canvas.width = canvas.height = 0; }
	}
	if (!rawPng) {
		let pixels = info?.alpha ? (await readJXL(bytes, {limit: {edge: 65536, pixels: PIXELS}, signal}).catch(() => null))?.pixels : null;
		if (!pixels) {
			await complete?.();
			pixels = await codec('decode', bytes.slice(), {format: 'uint8', colorSpace: 'srgb', unpremultiplyAlpha: true, maxPixels: PIXELS}, {signal, progress});
		}
		signal?.throwIfAborted();
		say('Making the file');
		outW = pixels.width; outH = pixels.height;
		rawPng = await writePng(pixels);
	}
	const decoder = ['ready', 'carried', 'stored'].includes(globalThis.RapierParts?.status('jxlcomplete')?.status);
	const meta = strip ? null : await metadataOf(decoder ? await unpackedMetadata(bytes, codec, {complete, signal}) : bytes, {location});
	const png = withPngMetadata(rawPng, meta);
	return {...resultOf(png, 'image/png'), before, back: 'png', ext: '.png', width: outW, height: outH, ...(meta?.removed && {located: true})};
}

function stillOf(bytes) {
	const parts = [bytes.subarray(0, 8)];
	for (let at = 8; at + 12 <= bytes.length;) {
		const size = (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0, name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
		if (at + 12 + size > bytes.length) break;
		if (!['acTL', 'fcTL', 'fdAT'].includes(name)) parts.push(bytes.subarray(at, at + 12 + size));
		at += 12 + size;
	}
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	for (let at = 0, part = 0; part < parts.length; at += parts[part++].length) out.set(parts[part], at);
	return out;
}

export const isRgbProfile = icc => !!icc && icc.length >= 132
	&& new DataView(icc.buffer, icc.byteOffset, icc.byteLength).getUint32(0) === icc.length
	&& String.fromCharCode(...icc.subarray(16, 20)) === 'RGB ';

export async function animationProfileOf(bytes) {
	if (isPng(bytes)) {
		const read = await readPng(stillOf(bytes), PIXELS, {colorsOnly: true});
		const icc = read && !read.browser ? read.options?.icc : null;
		return icc && !isSrgbProfile(icc) && isRgbProfile(icc) ? icc : null;
	}
	const icc = embeddedProfile(bytes);
	return icc && !isSrgbProfile(icc) && isRgbProfile(icc) ? icc : null;
}

export async function animationColors(bytes, type) {
	if (type === 'image/png') {
		const read = await readPng(stillOf(bytes), PIXELS, {colorsOnly: true});
		return !read || read.browser ? {browser: true} : read.options.icc ? isSrgbProfile(read.options.icc) ? {} : isRgbProfile(read.options.icc) ? {icc: read.options.icc} : displayP3Profile(read.options.icc) || {browser: true} : read.options;
	}
	if (type === 'image/webp' || type === 'image/avif') {
		const icc = embeddedProfile(bytes);
		if (icc) return isSrgbProfile(icc) ? {} : isRgbProfile(icc) ? {icc} : displayP3Profile(icc) || {browser: true};
		if (type === 'image/avif') return avifColors(bytes) || {};
	}
	return {};
}

const carriedSize = carried => globalThis.RapierImageAssets.imageDimensions(carried.subarray(0, Math.min(carried.length, 4 << 20)), 'image/jxl', true);
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };


async function opens(bytes) {
	try { (await createImageBitmap(new Blob([bytes], {type: 'image/jxl'}))).close(); return true; } catch (_) { return false; }
}

export const TRACE_WORDS = Object.freeze(['auto', 'small', 'photo', 'logo', 'text']);
const traceOf = word => word === 'small' ? {mode: 'auto', size: 'small'} : TRACE_WORDS.includes(word) ? {mode: word} : {};
async function traceToSvg(file, bytes, kind, {side = 0, crop = null, trace = '', complete, signal, say, progress, codec}) {
	const before = bytes.length, assets = globalThis.RapierImageAssets;
	say('Loading tracer');
	const ready = typeof _rapierPartReady === 'function' ? await _rapierPartReady('trace')
		: typeof RapierParts === 'object' ? await RapierParts.need('trace').then(() => true, () => false) : !!globalThis.RapierSvgTracePart;
	signal?.throwIfAborted();
	const tracer = globalThis.RapierSvgTracePart;
	if (!ready || !tracer) throw Object.assign(new Error('Couldn\u2019t load SVG trace.'), {shown: true});
	let source = file;
	if (kind === 'jxl') source = (await convertBack(bytes, {complete, signal, say, progress, codec})).blob;
	else if (!file.type) source = new Blob([bytes], {type: kind === 'png' ? 'image/png' : kind === 'jpeg' ? 'image/jpeg' : 'application/octet-stream'});
	const maxSide = side > 0 ? Math.min(1536, side) : 1536;
	let traced, outW, outH;
	if (crop) {
		say('Reading the picture'); progress(0.02);
		const cropped = cropPixels(await pixelsOf(source), crop);
		signal?.throwIfAborted();
		const target = side > 0 ? recommendedSize(cropped.width, cropped.height, side) : {width: cropped.width, height: cropped.height};
		outW = target.width; outH = target.height;
		let traceIn = cropped;
		if (Math.max(cropped.width, cropped.height) > maxSide) {
			const scaled = recommendedSize(cropped.width, cropped.height, maxSide);
			const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(cropped.data.buffer, cropped.data.byteOffset, cropped.width * cropped.height * 4), cropped.width, cropped.height), {resizeWidth: scaled.width, resizeHeight: scaled.height, resizeQuality: 'high'});
			const dstCanvas = new OffscreenCanvas(scaled.width, scaled.height);
			try {
				const ctx = dstCanvas.getContext('2d', {willReadFrequently: true});
				ctx.drawImage(bitmap, 0, 0);
				traceIn = {width: scaled.width, height: scaled.height, data: new Uint8Array(ctx.getImageData(0, 0, scaled.width, scaled.height).data.buffer)};
			} finally { bitmap.close(); dstCanvas.width = dstCanvas.height = 0; }
		}
		say('Tracing picture');
		traced = await tracer.traceRgba(traceIn.data, traceIn.width, traceIn.height, {colors: 'auto', detail: 'high', shapes: false, ...traceOf(trace)}, {signal, progress: p => progress(0.08 + 0.92 * p)});
	} else {
		say('Tracing picture');
		traced = await tracer.traceSource(source, {colors: 'auto', detail: 'high', maxSide, shapes: false, ...traceOf(trace)}, {signal, progress});
		const rawW = traced.naturalWidth || traced.width, rawH = traced.naturalHeight || traced.height;
		const sized = side > 0 ? recommendedSize(rawW, rawH, side) : {width: rawW, height: rawH};
		outW = sized.width; outH = sized.height;
	}
	signal?.throwIfAborted();
	let svgText = traced.svg;
	if (outW !== traced.width || outH !== traced.height) {
		svgText = svgText.replace(/^<svg\b[^>]*>/, tag => tag.replace(/\bwidth="[^"]*"/, 'width="' + outW + '"').replace(/\bheight="[^"]*"/, 'height="' + outH + '"'));
	}
	const rawSvg = new TextEncoder().encode(svgText);
	return {...resultOf(rawSvg, 'image/svg+xml'), before, svg: true, ext: '.svg', width: outW, height: outH};
}

const stillJpeg = () => Object.assign(new Error('Choose a still photo to make a smaller JPEG.'), {shown: true});
const bestAsItIs = () => Object.assign(new Error('No smaller at the same look, so not saved'), {shown: true, asItIs: true});
async function smallerJpeg(file, bytes, kind, {crop = null, location = true, signal, say, progress, codec}) {
	say('Making a smaller JPEG');
	const clean = kind === 'jpeg' && !crop && !location ? jpegWithoutPlace(bytes) : null;
	let input = clean?.bytes ?? bytes;
	if (kind !== 'jpeg' || crop) {
		const own = kind === 'png' ? await readPng(bytes, PIXELS) : null;
		let picture = own?.data && own.bitDepth !== 16 && !Object.keys(own.options || {}).length ? own : await pixelsOf(file);
		if (crop) picture = cropPixels(picture, crop);
		for (let at = 3; at < picture.data.length; at += 4) if (picture.data[at] !== 255) throw Object.assign(new Error('A JPEG has no transparency, so this picture stays as it is.'), {shown: true});
		input = {data: picture.data, width: picture.width, height: picture.height};
	}
	try {
		const made = await codec('smaller', input, {}, {signal, progress});
		return {...resultOf(made, 'image/jpeg'), before: bytes.length, ext: '.jpg', jpegOut: true, ...(clean?.removed && {located: true})};
	} catch (error) {
		if (error?.code === 'JXL_TARGET') throw bestAsItIs();
		throw error;
	}
}

export const pngOf = async read => read.png ?? withPngMetadata(await writePng(read, read.icc ? [await profileChunk(read.icc)] : read.linear ? [LINEAR] : [], read.gray), read.meta);
export async function drawableOf(file) {
	const read = await readPicture(await file.bytes(), file.name);
	return read && !read.float ? new Blob([await pngOf(read)], {type: 'image/png'}) : null;
}

export async function convert(file, {to = 'jxl', mode = 'lossless', quality: askedQuality, keep = {}, maxBytes = 0, side = 0, box = null, location = true, strip = false, mark = null, effort: asked = EFFORT.start, crop = null, trace = '', complete, signal, say = () => {}, progress = () => {}, codec = globalThis.RapierEmbeddedImages.codec, budget} = {}) {
	const effort = effortOf(asked, STILL_EFFORT), effortFor = () => effortOf(effort);
	const quality = qualityOf(askedQuality ?? QUALITY[mode]);
	let lossless = quality === 100, seen = '';
	const looked = picture => {
		if (!keep.screenshots || lossless || seen || !picture?.data) return;
		seen = picture.bitDepth === 16 ? 'photo' : classify(picture.data, picture.width, picture.height).look;
		if (seen === 'screenshot') lossless = true;
	};
	mode = lossless ? 'lossless' : mode === 'lossless' ? 'high' : mode;
	maxBytes = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 0;
	side = Number.isSafeInteger(side) && side > 0 ? side : 0;
	const head = await file.slice(0, 64).bytes();
	if (kindOf(head) === 'other' && mediaKind(head, file.type) === 'video') {
		if (to === 'svg') throw Object.assign(new Error('Choose a still picture to trace to SVG.'), {shown: true});
		if (to === 'jpeg') throw stillJpeg();
		if (to === 'copy') return null;
		return convertMedia(file, null, 'video', {mode, quality, effortFor, resultOf, signal, say, progress, codec, complete, side, box, maxBytes, mark, ...(budget ? {budget} : {})});
	}
	const bytes = await file.bytes();
	const read = to === 'copy' ? null : await readPicture(bytes, file.name, signal);
	if (read && !read.float) {
		return {...await convert(new File([await pngOf(read)], file.name, {type: 'image/png'}), arguments[1]), before: bytes.length, ...read.left && {left: read.left}};
	}
	if (to !== 'copy' && pictureBroken(bytes)) throw new Error('This picture is damaged.');
	const kind = read ? 'hdr' : kindOf(bytes), before = bytes.length;
	if (to === 'copy') {
		const copy = withoutLocation(await unpackedMetadata(bytes, codec, {complete, signal}));
		if (kind === 'jxl' && copy?.removed && carriesJpeg(bytes)) {
			const jpeg = await codec('restore', bytes.slice(), {}, {signal}), clean = jpegWithoutPlace(jpeg);
			if (!clean.removed && !(await metadataOf(bytes, {location: false}))?.removed) return {...resultOf(bytes, file.type), before, removed: false};
			const again = await convert(new File([clean.bytes], 'picture.jpg', {type: 'image/jpeg'}), {mode: 'lossless', effort, signal, progress, codec});
			if (!again.exact) throw new Error('notexact');
			return {...again, before, removed: true};
		}
		return copy && {...resultOf(copy.bytes, file.type), before, removed: copy.removed, ...(copy.unread && {unread: true})};
	}
	const camera = kind === 'other' && !isDng(bytes) && formatOf(bytes, file.name)?.id === 'camraw';
	if (camera || kind === 'other' && isDng(bytes)) {
		if (to === 'svg') throw Object.assign(new Error('Choose a still picture to trace to SVG.'), {shown: true});
		if (to === 'jpeg') throw stillJpeg();
		say('Making the DNG');
		const dng = async quality => toJxlDng(camera ? {...cameraDng(await unpackRaw(bytes, {signal}), bytes), before} : bytes, {codec: codec.besides || codec, effort: effort === EFFORT.start ? RAW_EFFORT : effort, quality, location, signal, progress});
		let made = await dng(keep.raw ? 100 : quality);
		if (!made.exact && !clearlySmaller(made.bytes.length, before)) made = await dng(100);
		if (camera && made.bytes.length >= before) throw bestAsItIs();
		return {...resultOf(made.bytes, 'image/x-adobe-dng'), before, exact: false, mode: made.exact ? 'lossless' : mode, ext: '.jxl.dng', width: made.width, height: made.height, located: made.located};
	}
	const isSvg = formatOf(bytes)?.id === 'svg';
	if (isSvg) {
		let svgBytes, svgInfo;
		try {
			svgBytes = globalThis.RapierImageAssets?.normalizeSVG ? globalThis.RapierImageAssets.normalizeSVG(bytes) : bytes;
			svgInfo = globalThis.RapierImageAssets?.inspectSVG ? globalThis.RapierImageAssets.inspectSVG(svgBytes) : {width: 0, height: 0};
		} catch (_) { throw Object.assign(new Error('Choose a valid SVG image.'), {shown: true}); }
		if (to === 'svg') return {...resultOf(svgBytes, 'image/svg+xml'), before, svg: true, ext: '.svg', width: svgInfo.width, height: svgInfo.height};
		file = new File([svgBytes], file.name || 'drawing.svg', {type: 'image/svg+xml'});
	}
	if (to === 'svg') return traceToSvg(file, bytes, kind, {side, crop, trace, complete, signal, say, progress, codec});
	const animation = !isSvg && (kind === 'other' || kind === 'png') ? mediaKind(bytes, file.type) : '';
	if (to === 'jpeg') {
		if (isSvg || animation || kind === 'jxl' || kind === 'hdr') throw stillJpeg();
		return smallerJpeg(file, bytes, kind, {crop, location, signal, say, progress, codec});
	}
	if (animation && animation !== 'video') {
		const meta = !strip ? await metadataOf(bytes, {location, changed: !!(side || box || mark)}) : null;
		const made = await convertMedia(file, bytes, animation, {mode, quality, effortFor, resultOf: raw => resultOf(withMetadata(raw, meta)), signal, say, progress, codec, complete, side, box, maxBytes, mark, ...(budget ? {budget} : {}), colors: await animationColors(bytes, animation)});
		if (made) return {...made, ...(meta?.removed && {located: true})};
	}
	if (kind === 'jxl') return convertBack(bytes, {location, strip, complete, signal, say, progress, codec});
	const fits = size => !maxBytes || size <= maxBytes;
	const missed = () => Object.assign(new Error('Cannot fit under ' + bytesWords(maxBytes) + '.'), {shown: true});
	let jpegSize = null;
	if (kind === 'jpeg') try { jpegSize = globalThis.RapierImageAssets.imageDimensions(bytes.subarray(0, Math.min(bytes.length, 4 << 20)), 'image/jpeg', true); } catch (_) {}
	const inBox = (width, height) => Math.max(1, Math.round(Math.max(width, height) * Math.min(1, box.width / width, box.height / height)));
	if (box && jpegSize) side = inBox(jpegSize.width, jpegSize.height);
	const shrinks = !!side && (!jpegSize || Math.max(jpegSize.width, jpegSize.height) > side) || !!box && !jpegSize;
	let exact = null, whole = null, damaged = false;
	const readerSaid = error => { if (error?.name === 'AbortError' || exhausted(error)) throw error; damaged = scanBroken(error); };
	const carryOnly = lossless || keep.jpeg;
	const carrySpan = carryOnly ? 1 : 0.12;
	if (kind === 'jpeg' && before <= CARRY_BYTES && !shrinks && !crop && !mark) {
		const carry = strip ? jpegWithoutMetadata(bytes) : location ? {bytes, removed: false} : jpegWithoutPlace(bytes);
		const carryProgress = carryOnly ? progress : value => progress(Math.max(0, Math.min(1, value)) * carrySpan);
		if (carry) try {
			say('Carrying the JPEG');
			const carried = await codec('recompress', carry.bytes.slice(), {effort, ...effort < 10 && {gainMap: true}}, {signal, progress: carryProgress});
			say('Checking it restores the original'); progress(carrySpan);
			const restored = await codec('restore', carried.slice(), {}, {signal});
			if (same(restored, carry.bytes)) whole = carried;
			if (whole) exact = {...resultOf(carried), before, exact: true, jpeg: true, mode: 'lossless', quality: 100, located: carry.removed, ...carriedSize(carried)};
		} catch (error) { readerSaid(error); }
		if (exact && carryOnly && fits(exact.size)) return exact;
	} else if (kind === 'jpeg' && before <= CARRY_BYTES && !mark) await codec('recompress', bytes.slice(), {effort: 1}, {signal}).catch(readerSaid);
	const pixelBase = exact && !carryOnly ? carrySpan : 0;
	const pixelProgress = pixelBase ? value => progress(pixelBase + Math.max(0, Math.min(1, value)) * (1 - pixelBase)) : progress;
	say('Reading the picture'); progress(pixelBase);
	let own = null, profile = null, note = '', hdr = null;
	if (kind === 'png') {
		own = await readPng(bytes, PIXELS);
		looked(own);
		if (!lossless && own?.data) own = lossyPng(own) || (note = 'colors', null);
	} else if (read) hdr = {data: read.data, width: read.width, height: read.height, options: {transferFunction: 'linear'}};
	else if (kind === 'hdr') {
		await complete?.();
		const {data, width, height, parts: _, ...options} = await codec('read-hdr', bytes, {maxPixels: PIXELS}, {signal});
		hdr = {data, width, height, options: Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))};
	} else profile = embeddedProfile(bytes);
	const heicInput = kind === 'other' && isHeic(bytes), wideHeic = heicInput && parseHeicMeta(bytes).bitDepth > 8;
	const said = !own && !profile && !hdr && kind === 'other' ? (heicInput ? heicCicp(bytes) : avifColors(bytes)) : null, declared = said?.browser ? null : said;
	if (said?.browser) note = 'colors';
	if (own?.browser) note = own.depth === 16 && lossless ? 'bits8' : 'colors';
	const readSourcePixels = async (srgb = false) => {
		let read;
		if (srgb) read = hdr ? hdrToSrgb(hdr) : await pixelsOf(file);
		else if (hdr) read = {...hdr, data: hdr.data.slice()};
		else if (own?.data) read = await readPng(bytes, PIXELS) || await pixelsOf(file);
		else if (profile) read = {...await pixelsOf(file, {raw: true, wide: wideHeic, signal}), options: {icc: profile}};
		else if (declared) read = {...await pixelsOf(file, {raw: true, wide: wideHeic, signal}), options: declared};
		else read = await pixelsOf(file, {raw: wideHeic, wide: wideHeic, signal});
		return crop ? cropPixels(read, crop) : read;
	};
	let picture = hdr || (own?.data ? own : profile ? {...await pixelsOf(file, {raw: true, wide: wideHeic, signal}), options: {icc: profile}} : declared ? {...await pixelsOf(file, {raw: true, wide: wideHeic, signal}), options: declared} : await pixelsOf(file, {raw: wideHeic, wide: wideHeic, signal}));
	if (crop) picture = cropPixels(picture, crop);
	if (!hdr) looked(picture);
	if (box) side = inBox(picture.width, picture.height);
	if (mark) { picture = await readSourcePixels(true); note = ''; await mark(picture); }
	let gain = null;
	if (kind === 'jpeg' && !maxBytes && !mark) try {
		const longer = Math.max(picture.width, picture.height);
		gain = await gainMapOf(bytes, {whole, crop, scale: side ? Math.min(1, side / longer) : 1, fidelity: lossless ? 'exact' : {quality}, effort, codec, signal});
	} catch (error) { if (error?.name === 'AbortError' || exhausted(error)) throw error; console.warn('jhgm', error); }
	const changed = !!(crop || mark || side && Math.max(picture.width, picture.height) > side);
	const told = !strip && (kind === 'jpeg' || kind === 'png' || kind === 'other') ? await metadataOf(bytes, {location, changed, gain: !!gain}) : null, meta = gain ? {...told, gain} : told;
	const room = maxBytes ? maxBytes - metadataBytes(meta) : 0;
	if (maxBytes && room < 1) throw missed();
	const shown = await globalThis.RapierEmbeddedImages.whenJxlDisplayKnown?.() === true;
	for (let attempt = 0;; attempt++) {
		const native = {...picture.bitDepth === 16 && {bitDepth: 16}, ...picture.options};
		const input = data => ({width: picture.width, height: picture.height, data, ...native});
		const work = {signal, progress: pixelProgress, carried: !!exact};
		const resize = side && Math.max(picture.width, picture.height) > side;
		const sized = resize ? {[picture.width >= picture.height ? 'width' : 'height']: side} : null;
		const encode = async (data, exactly) => {
			const fidelity = exactly || lossless && !room ? 'exact' : {quality};
			if (resize) return codec('variants', input(data), {outputs: [{...sized, ...room ? {maxBytes: room, fidelity: exactly ? 'exact' : {quality}} : {fidelity}}], effort: Math.min(effort, 9), maxPixels: PIXELS}, work);
			if (room && !exactly) return codec('fit', input(data), {maxBytes: room, fidelity: {quality}, effort: Math.min(effort, 9), maxPixels: PIXELS}, work);
			return codec('encode', input(data), {fidelity, effort, maxPixels: PIXELS}, work);
		};
		try {
			say('Making the file');
			let made = await encode(picture.data), fallback = false, refused = false;
			if (made.moved) return {...exact, mode, also: exact};
			const madeLossless = made.fidelity ? made.fidelity === 'exact' : lossless;
			if (shown && !await opens(made)) {
				if (madeLossless) refused = true;
				else {
					say('Making it lossless'); progress(pixelBase);
					const reread = await readSourcePixels(attempt > 0);
					const exactly = await encode(reread.data, true).catch(error => { if (error?.code === 'JXL_TARGET') return null; throw error; });
					if (exactly && fits(exactly.length + metadataBytes(meta)) && await opens(exactly)) { made = exactly; fallback = true; }
					else refused = true;
				}
			}
			const size = sized ? {width: Math.max(1, Math.round(sized.width ?? picture.width * side / picture.height)), height: Math.max(1, Math.round(sized.height ?? picture.height * side / picture.width))} : {width: picture.width, height: picture.height};
			const result = {...resultOf(withMetadata(made, meta)), before, exact: false, jpeg: kind === 'jpeg', ...damaged && {damaged}, mode: fallback || madeLossless ? 'lossless' : mode === 'lossless' ? 'high' : mode, fallback, refused, note, ...size,
				...resize && {side}, located: !!meta?.removed, quality: made.fidelity?.quality ?? (madeLossless ? 100 : quality), ...seen && {look: seen}};
			return exact ? {...(clearlySmaller(result.size, exact.size) && !result.refused || !fits(exact.size) ? result : {...exact, mode, exactKept: true}), also: exact} : result;
		} catch (error) {
			if (error?.code === 'JXL_TARGET') throw missed();
			if (attempt || !picture.options?.icc || error?.name === 'AbortError' || exhausted(error) || !/^JXL_(INPUT|OPTIONS|SIZE|RGBA)$/.test(error?.code || '')) throw error;
			console.warn('JPEG XL profile refused', error.code, error.message);
			note = own?.depth === 16 || picture.bitDepth === 16 ? 'bits8' : 'colors';
			picture = await readSourcePixels(true);
		}
	}
}
