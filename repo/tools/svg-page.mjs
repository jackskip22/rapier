// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {STANDALONE, pageData} from '../door-worker.js';
import {svgTraceWorkerSource} from '../images/svg-trace.mjs';
import {partsCss} from './gallery-page.mjs';
import {pageLinks} from './seo-page.mjs';

const PATH = '/svg', ORIGIN = 'https://rapier.website';
const page = STANDALONE[PATH];
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsonInScript = value => JSON.stringify(value).replace(/</g, '\\u003c');

export const STYLES = Object.freeze([
	{id: 'auto', word: 'Auto', hint: 'Reads the picture and picks the best fit.'},
	{id: 'photo', word: 'Photo', hint: 'Photographs and shaded art, with soft edges and many colors.'},
	{id: 'logo', word: 'Logo', hint: 'Logos, icons and flat art, with gradients kept.'},
	{id: 'text', word: 'Text', hint: 'Text, line drawings and sketches, with crisp edges.'},
]);
export const QUALITIES = Object.freeze([
	{id: 'small', word: 'Small', hint: 'About 65% smaller than Balanced, with a little less detail.'},
	{id: 'balanced', word: 'Balanced', hint: 'The tracer’s usual detail for the style.'},
	{id: 'highest', word: 'Highest', hint: 'The most detail and the largest file. It traces every picture the same way, so the style does not apply.'},
]);
const CLOSE = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
const LONGEST_SIDE = 1536;

export const LAYOUT = `body{min-height:100dvh}
button:focus-visible,a:focus-visible,.svg-page__drop:has(input:focus-visible) span{text-decoration:underline;text-decoration-thickness:3px;text-underline-offset:.2em}
.svg-page{max-width:720px;margin:0 auto;padding:calc(var(--space-2) + env(safe-area-inset-top,0px)) max(var(--space-4),env(safe-area-inset-right,0px)) calc(var(--space-8) + env(safe-area-inset-bottom,0px)) max(var(--space-4),env(safe-area-inset-left,0px))}
.svg-page__bar{display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);min-height:48px}
.svg-page__home{color:var(--color-text);font:var(--fw-semibold) var(--text-lg)/1 var(--font-mono);letter-spacing:-.02em}
.svg-page__open{width:auto;display:inline-flex;align-items:center;gap:var(--space-2);min-height:48px;text-decoration:none}
.svg-page__open svg{flex:none}
.svg-page h1{margin:var(--space-6) 0 var(--space-2);color:var(--color-text);font:var(--fw-semibold) clamp(2.5rem,9vw,4rem)/1 var(--font-sans);letter-spacing:-.035em;text-transform:lowercase}
.svg-page__lead{margin:0 0 var(--space-6);color:var(--color-text);font:var(--fw-regular) var(--text-base)/1.5 var(--font-sans)}
.svg-page h2{margin:var(--space-6) 0 var(--space-2);color:var(--color-text);font:var(--fw-semibold) var(--text-xs)/1.25 var(--font-mono);letter-spacing:var(--track-caps-ui);text-transform:uppercase}
.svg-page__drop{position:relative;display:flex;align-items:center;justify-content:center;min-height:132px;padding:var(--space-4);background:var(--color-surface-2);color:var(--color-text);border:1px dashed var(--color-border);text-align:center;cursor:pointer;font:var(--fw-semibold) var(--text-sm)/1.3 var(--font-mono);letter-spacing:var(--track-caps-ui);text-transform:uppercase}
.svg-page__drop:focus-within,.svg-page__drop[data-over]{background:var(--color-surface-hover)}
@media (hover:hover) and (pointer:fine){.svg-page__drop:hover{background:var(--color-surface-hover)}}
.svg-page__drop input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.svg-page .theme-switcher{width:100%}
.svg-page .theme-switcher__btn{flex:1 1 0;width:auto;min-width:0;padding:0 2px;white-space:nowrap}
.svg-page [data-disabled="true"]{opacity:.45}
.svg-page__label{display:flex;align-items:center;gap:var(--space-1);margin:var(--space-6) 0 var(--space-2)}
.svg-page__label h2{margin:0}
.svg-page__tip-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-6px 0;padding:0;border:0;background:none;color:var(--color-text-secondary);cursor:pointer}
.svg-page__tip-btn svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.svg-page__tip-btn:focus-visible{color:var(--color-text);background:linear-gradient(currentColor,currentColor) center bottom/13px 3px no-repeat}
.svg-page__hint{position:fixed;inset:auto;margin:0;max-width:min(280px,calc(100vw - 2 * var(--space-4)));padding:var(--space-2) var(--space-3);border:1px solid var(--color-border);background:var(--color-bg);color:var(--color-text);font:var(--fw-regular) var(--text-sm)/1.45 var(--font-sans)}
.svg-page__view{display:flex;align-items:center;justify-content:center;min-height:220px;margin-top:var(--space-6);padding:var(--space-3);background:var(--color-surface-2)}
.svg-page__view img{display:block;max-width:100%;max-height:60dvh;object-fit:contain}
.svg-page__view:empty::before{content:attr(data-empty);color:var(--color-text-secondary);font:var(--fw-regular) var(--text-sm)/1.4 var(--font-sans)}
.svg-page__info,.svg-page__message{margin:var(--space-2) 0 0;color:var(--color-text);font:var(--fw-regular) var(--text-sm)/1.45 var(--font-mono);overflow-wrap:anywhere}
.svg-page__message{color:var(--color-text-secondary);min-height:1.45em}
[data-state="error"] .svg-page__message{color:var(--color-error)}
#svg-save,#svg-cancel{margin-top:var(--space-4);justify-content:center;text-align:center;width:100%}
#svg-save:disabled{opacity:.45;cursor:default}
.svg-page__links{margin:var(--space-8) 0 0;color:var(--color-text);font:var(--fw-regular) var(--text-xs)/1.6 var(--font-sans)}
.svg-page__links a{color:var(--color-text);text-decoration:underline;text-underline-offset:.2em}`;

function script() {
	const data = JSON.parse(document.getElementById('svg-data').textContent);
	const workerSource = JSON.parse(document.getElementById('svg-trace-worker').textContent);
	const $ = id => document.getElementById(id);
	const result = $('svg-result'), view = $('svg-view'), info = $('svg-info'), message = $('svg-message'), save = $('svg-save'), cancel = $('svg-cancel');
	const styleBox = $('svg-style'), qualityBox = $('svg-quality'), drop = $('svg-drop'), input = $('svg-file');
	const PIXEL_LIMIT = 268435456;
	const IMAGE_EXT = /\.(?:png|jpe?g|jfif|pjpeg|pjp|webp|gif|avif|bmp|ico|cur|jxl|hei[cf]|tiff?)$/i;
	const OTHER_IMG_EXT = /\.(?:tiff?|psd|exr|hdr|dng|cr2|nef|arw|orf|rw2)$/i;
	const VIDEO_EXT = /\.(?:mp4|m4v|mov|webm|mkv|avi|ogv|3gp)$/i;
	let style = 'auto', quality = 'balanced', picture = null, pending = null, generation = 0, worker = null, shown = null, previewUrl = null, lastTick = 0;

	Object.defineProperty(view, 'dataset', {
		value: {
			get empty() { return view.getAttribute('data-empty'); },
			get svg() { return shown ? shown.svg : undefined; },
		},
	});

	const OPTIONS = {
		of: () => quality === 'highest' ? {detail: 'high', colors: 'auto'}
			: {mode: style, ...(quality === 'small' ? {size: 'small'} : {}), colors: 'auto'},
	};
	const exhausted = error => /out of memory|allocation failed|Array buffer allocation|Invalid (?:typed )?array length/i.test(String(error?.message || ''));
	const plainError = error => exhausted(error) ? 'Not enough memory on this device for this picture.' : (error?.message || 'The picture could not be traced.');
	const state = (name, text = '') => {
		const working = name === 'working';
		result.dataset.state = name;
		result.setAttribute('aria-busy', String(working));
		cancel.hidden = !working;
		save.hidden = working;
		message.textContent = text;
	};
	const kb = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';
	const svgName = name => (String(name || '')
		.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
		.replace(/\.[a-z][a-z0-9]{0,4}$/i, '')
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, '') || 'picture') + '.svg';
	const ascii = (bytes, at, text) => bytes.length >= at + text.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

	function mark(box, value, attribute) {
		for (const button of box.querySelectorAll('button')) {
			const on = button.dataset[attribute] === value;
			button.toggleAttribute('data-active', on);
			button.setAttribute('aria-checked', String(on));
			button.tabIndex = on ? 0 : -1;
		}
	}
	function describe() {
		const off = quality === 'highest';
		$('svg-style-hint').textContent = data.styles.find(s => s.id === style).hint;
		$('svg-quality-hint').textContent = data.qualities.find(q => q.id === quality).hint;
		styleBox.dataset.disabled = String(off);
		styleBox.setAttribute('aria-disabled', String(off));
		for (const button of styleBox.querySelectorAll('button')) button.setAttribute('aria-disabled', String(off));
	}
	async function kindOf(file) {
		const type = (file.type || '').toLowerCase(), name = file.name || '';
		const head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
		if (type === 'image/svg+xml' || /\.svgz?$/i.test(name)) return 'svg';
		const sample = new TextDecoder().decode(head);
		if (/^\s*(?:\uFEFF)?(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)*(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(sample)) return 'svg';
		if (type.startsWith('video/') || VIDEO_EXT.test(name)) return 'video';
		if (ascii(head, 4, 'ftyp')) {
			const brands = new TextDecoder().decode(head.subarray(8, Math.min(head.length, 32)));
			if (/^(?:heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)/.test(brands) || /heic|heix|hevc/.test(brands)) return 'heic';
			if (/^(?:avif|avis)/.test(brands) || /avif|avis/.test(brands)) return 'raster';
			if (/^(?:isom|mp41|mp42|M4V |qt  |avc1|3gp)/.test(brands)) return 'video';
		}
		if (/^image\/hei[cf]/i.test(type) || /\.hei[cf]$/i.test(name)) return 'heic';
		if (type === 'image/jxl' || /\.jxl$/i.test(name) || head[0] === 0xff && head[1] === 0x0a ||
			head[0] === 0 && head[1] === 0 && head[2] === 0 && head[3] === 12 && ascii(head, 4, 'JXL ')) return 'jxl';
		if (type === 'image/tiff' || OTHER_IMG_EXT.test(name) ||
			head[0] === 0x49 && head[1] === 0x49 && head[2] === 42 && head[3] === 0 ||
			head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 42 ||
			ascii(head, 0, '8BPS') || head[0] === 0x76 && head[1] === 0x2f && head[2] === 0x31 && head[3] === 0x01) return 'unsupported';
		if (head[0] === 0x89 && ascii(head, 1, 'PNG') ||
			head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ||
			ascii(head, 0, 'GIF8') ||
			ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP') ||
			ascii(head, 0, 'BM') ||
			head[0] === 0 && head[1] === 0 && (head[2] === 1 || head[2] === 2) && head[3] === 0 ||
			type.startsWith('image/') || IMAGE_EXT.test(name)) return 'raster';
		return 'other';
	}
	async function rgbaOf(file) {
		const kind = await kindOf(file);
		if (kind === 'svg') throw new Error('This file is already an SVG.');
		if (kind === 'video') throw new Error('Choose a still picture to trace to SVG.');
		if (kind === 'other') throw new Error('Choose a picture: PNG, JPG, WebP, GIF, AVIF or JPEG XL.');
		if (!file.size) throw new Error('This picture could not be read.');
		let bitmap;
		try {
			bitmap = await createImageBitmap(file);
		} catch (_) {
			if (kind === 'heic') throw new Error('This browser cannot read HEIC pictures. Convert it to PNG or JPG first.');
			if (kind === 'jxl') throw new Error('This JPEG XL picture could not be read in this browser.');
			if (kind === 'unsupported') throw new Error('This browser cannot read this image format. Convert it to PNG or JPG first.');
			throw new Error('This picture could not be read.');
		}
		const canvas = document.createElement('canvas');
		try {
			const naturalWidth = bitmap.width, naturalHeight = bitmap.height;
			if (!(naturalWidth > 0 && naturalHeight > 0)) throw new Error('This picture could not be read.');
			if (naturalWidth * naturalHeight > PIXEL_LIMIT) throw new Error('This picture is over 268 megapixels.');
			const scale = Math.min(1, data.longestSide / Math.max(naturalWidth, naturalHeight));
			const width = Math.max(1, Math.round(naturalWidth * scale)), height = Math.max(1, Math.round(naturalHeight * scale));
			if (scale < 1) {
				const resized = await createImageBitmap(bitmap, {resizeWidth: width, resizeHeight: height, resizeQuality: 'high'});
				bitmap.close?.();
				bitmap = resized;
			}
			canvas.width = width; canvas.height = height;
			const context = canvas.getContext('2d', {willReadFrequently: true});
			if (!context) throw new Error('This picture could not be read.');
			context.drawImage(bitmap, 0, 0, width, height);
			return {
				rgba: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer),
				width, height, naturalWidth, naturalHeight, scaled: scale < 1,
			};
		} finally {
			bitmap?.close?.();
			canvas.width = canvas.height = 0;
		}
	}
	function stop() { if (worker) { worker.terminate(); worker = null; } }
	function cancelTrace() {
		if (result.dataset.state !== 'working') return;
		++generation;
		pending = null;
		stop();
		const hadFocus = document.activeElement === cancel;
		state(shown ? 'done' : 'idle', 'Canceled.');
		if (hadFocus) (save.disabled ? input : save).focus();
	}
	function trace(rgba, width, height, options, onProgress) {
		stop();
		const url = URL.createObjectURL(new Blob([workerSource], {type: 'text/javascript'}));
		const mine = new Worker(url, {name: 'rapier-svg-trace'});
		URL.revokeObjectURL(url);
		worker = mine;
		const copy = rgba.slice();
		return new Promise((resolve, reject) => {
			mine.onmessage = event => {
				const reply = event.data || {};
				if (reply.progress !== undefined && reply.ok === undefined) { onProgress(reply.progress); return; }
				mine.terminate(); if (worker === mine) worker = null;
				reply.ok ? resolve(reply) : reject(new Error(reply.error || 'The picture could not be traced.'));
			};
			mine.onerror = event => {
				event.preventDefault?.();
				mine.terminate(); if (worker === mine) worker = null;
				reject(new Error(event.message || 'The picture could not be traced.'));
			};
			mine.onmessageerror = () => {
				mine.terminate(); if (worker === mine) worker = null;
				reject(new Error('The picture could not be traced.'));
			};
			mine.postMessage({id: 1, rgba: copy, width, height, options}, [copy.buffer]);
		});
	}
	async function run(chosen = null) {
		const target = chosen || pending || (picture && {file: picture.file, promise: Promise.resolve(picture.pixels)});
		if (!target) return;
		const mine = ++generation;
		stop();
		lastTick = 0;
		state('working', 'Tracing');
		let pixels;
		try {
			pixels = await target.promise;
		} catch (error) {
			if (pending === target) pending = null;
			if (mine !== generation) return;
			state('error', plainError(error));
			return;
		}
		if (pending === target) pending = null;
		picture = {file: target.file, pixels};
		if (mine !== generation) return;
		const {rgba, width, height, naturalWidth, naturalHeight, scaled} = pixels;
		const scalePrefix = scaled ? 'Scaled to ' + width + '×' + height + ' · ' : '';
		if (scaled) message.textContent = scalePrefix + 'Tracing';
		try {
			const traced = await trace(rgba, width, height, OPTIONS.of(), progress => {
				if (mine !== generation) return;
				const now = performance.now();
				if (lastTick && now - lastTick < 180 && progress < 0.99) return;
				lastTick = now;
				message.textContent = scalePrefix + 'Tracing ' + Math.round(progress * 100) + '%';
			});
			if (mine !== generation) return;
			const svg = traced.svg, blob = new Blob([svg], {type: 'image/svg+xml'}), bytes = blob.size;
			const label = target.file.name || 'Pasted picture';
			if (previewUrl) URL.revokeObjectURL(previewUrl);
			previewUrl = URL.createObjectURL(blob);
			const img = document.createElement('img');
			img.decoding = 'async';
			img.alt = 'Traced SVG: ' + label;
			img.src = previewUrl;
			view.replaceChildren(img);
			shown = {svg, blob, name: target.file.name};
			const dims = scaled ? naturalWidth + '×' + naturalHeight + ' scaled to ' + width + '×' + height : width + '×' + height;
			info.textContent = label + ' · ' + dims + ' · SVG ' + kb(bytes) + (traced.stats?.shapes ? ' · ' + traced.stats.shapes + ' shapes' : '');
			save.disabled = false;
			state('done', '');
		} catch (error) {
			if (mine !== generation) return;
			state('error', plainError(error));
		}
	}
	function choose(files) {
		const list = [...(files || [])].filter(Boolean);
		const file = list.find(item => item.type.startsWith('image/') || (!item.type && IMAGE_EXT.test(item.name || ''))) || list[0];
		if (!file) return;
		const next = {file, promise: rgbaOf(file)};
		next.promise.catch(() => {});
		pending = next;
		run(next);
	}
	input.addEventListener('change', () => { choose(input.files); input.value = ''; });
	for (const name of ['dragenter', 'dragover']) drop.addEventListener(name, event => { event.preventDefault(); drop.dataset.over = ''; });
	drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget)) delete drop.dataset.over; });
	drop.addEventListener('drop', event => { event.preventDefault(); delete drop.dataset.over; choose(event.dataTransfer?.files); });
	document.addEventListener('dragover', event => { if (!drop.contains(event.target)) event.preventDefault(); });
	document.addEventListener('drop', event => {
		if (drop.contains(event.target)) return;
		event.preventDefault();
		delete drop.dataset.over;
		choose(event.dataTransfer?.files);
	});
	document.addEventListener('paste', event => {
		const cd = event.clipboardData;
		if (!cd) return;
		const direct = [...(cd.files || [])];
		const items = direct.length ? direct : [...(cd.items || [])].filter(item => item && item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
		if (!items.length) return;
		event.preventDefault();
		choose(items);
	});
	cancel.addEventListener('click', cancelTrace);
	for (const tip of document.querySelectorAll('.svg-page__tip-btn')) tip.addEventListener('click', () => {
		const pop = $(tip.getAttribute('aria-controls')), at = tip.getBoundingClientRect();
		pop.style.top = Math.round(at.bottom + 6) + 'px';
		pop.style.left = Math.round(Math.max(16, Math.min(at.left, innerWidth - 16 - Math.min(280, innerWidth - 32)))) + 'px';
		pop.togglePopover();
	});
	document.addEventListener('keydown', event => {
		if (event.key === 'Escape' && result.dataset.state === 'working') { event.preventDefault(); cancelTrace(); }
	});
	styleBox.addEventListener('click', event => {
		const button = event.target.closest('button[data-style]');
		if (!button || quality === 'highest') return;
		if (style === button.dataset.style && result.dataset.state === 'working') return;
		style = button.dataset.style; mark(styleBox, style, 'style'); describe(); run();
	});
	qualityBox.addEventListener('click', event => {
		const button = event.target.closest('button[data-quality]');
		if (!button) return;
		if (quality === button.dataset.quality && result.dataset.state === 'working') return;
		quality = button.dataset.quality; mark(qualityBox, quality, 'quality'); describe(); run();
	});
	for (const box of [styleBox, qualityBox]) box.addEventListener('keydown', event => {
		if (box === styleBox && quality === 'highest') return;
		const buttons = [...box.querySelectorAll('button')], at = buttons.indexOf(document.activeElement);
		if (at < 0) return;
		let next = -1;
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (at + 1) % buttons.length;
		else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (at - 1 + buttons.length) % buttons.length;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = buttons.length - 1;
		if (next < 0) return;
		event.preventDefault(); buttons[next].click(); buttons[next].focus();
	});
	save.addEventListener('click', () => {
		if (!shown) return;
		const link = document.createElement('a');
		link.href = URL.createObjectURL(shown.blob);
		link.download = svgName(shown.name);
		document.body.append(link); link.click(); link.remove();
		setTimeout(() => URL.revokeObjectURL(link.href), 60000);
	});
	mark(styleBox, style, 'style'); mark(qualityBox, quality, 'quality'); describe();
}

const INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
const labelHtml = (id, label) => `<div class="svg-page__label"><h2 id="${id}-title">${label}</h2><button type="button" class="svg-page__tip-btn" id="${id}-info" aria-label="About ${label}" aria-haspopup="dialog" aria-controls="${id}-hint">${INFO}</button></div>`;
const switchHtml = (id, label, hintId, attribute, choices) => `<div class="theme-switcher theme-switcher--joined theme-switcher--onoff" id="${id}" role="radiogroup" aria-label="${label}" aria-describedby="${hintId}">` +
	choices.map(choice => `<button type="button" class="theme-switcher__btn onoff-btn" role="radio" aria-checked="false" data-${attribute}="${choice.id}">${escape(choice.word)}</button>`).join('') + '</div>';

export async function svgPage(root) {
	const [app, source] = await Promise.all(['editor/styles/rapier-app.css', 'editor/styles/rapier-source.css'].map(file => readFile(join(root, file), 'utf8')));
	const font = async (family, file) => '@font-face{font-family:\'' + family + '\';src:url(data:font/woff2;base64,' + (await readFile(join(root, 'shell/fonts', file))).toString('base64') + ') format(\'woff2\');font-weight:400 700;font-display:swap}';
	const css = await font('Geist', 'Geist.wght400-700.woff2') + '\n' + await font('Geist Mono', 'GeistMono.wght400-700.woff2') + '\n' +
		partsCss(app) + '\n' + partsCss(source) + '\n' + LAYOUT;
	const url = ORIGIN + PATH, card = ORIGIN + '/' + page.image;
	const data = {styles: STYLES, qualities: QUALITIES, longestSide: LONGEST_SIDE};
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(page.title)}</title>
<meta name="description" content="${escape(page.description)}">
<link rel="canonical" href="${url}">
<meta name="theme-color" content="#000000">
<link rel="icon" href="/icon-192.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Rapier">
<meta property="og:title" content="${escape(page.title)}">
<meta property="og:description" content="${escape(page.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${card}">
<meta property="og:image:width" content="${page.imageSize[0]}">
<meta property="og:image:height" content="${page.imageSize[1]}">
<meta property="og:image:alt" content="${escape(page.imageAlt)}">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escape(page.title)}">
<meta name="twitter:description" content="${escape(page.description)}">
<meta name="twitter:image" content="${card}">
<script type="application/ld+json">${jsonInScript(pageData(PATH))}</script>
<style>
${css}
</style>
</head>
<body>
<script>(() => { let theme = 'system'; try { theme = JSON.parse(localStorage.getItem('rapier:preference:theme')) || theme; } catch (_) {}
const light = theme === 'light' || theme !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches;
document.body.classList.toggle('light', light); document.documentElement.style.colorScheme = light ? 'light' : 'dark';
document.querySelector('meta[name="theme-color"]').content = light ? '#ffffff' : '#000000'; })();</script>
<div class="svg-page">
<header class="svg-page__bar"><a class="svg-page__home" href="/">rapier</a><a class="settings-action-btn svg-page__open" href="/" aria-label="Open Rapier and leave this page"><span>Open Rapier</span>${CLOSE}</a></header>
<main>
<h1>${escape(page.h1)}</h1>
<p class="svg-page__lead">${escape(page.lead)}</p>
<label class="svg-page__drop" id="svg-drop"><span>Choose or drop a picture</span><input type="file" id="svg-file" accept="image/*,.jxl,.heic,.heif,.avif,.webp,.ico" aria-label="Choose a picture"></label>
${labelHtml('svg-style', 'Style')}
${switchHtml('svg-style', 'Style', 'svg-style-hint', 'style', STYLES)}
<p class="svg-page__hint" id="svg-style-hint" popover="auto" role="dialog" aria-label="Style"></p>
${labelHtml('svg-quality', 'Quality')}
${switchHtml('svg-quality', 'Quality', 'svg-quality-hint', 'quality', QUALITIES)}
<p class="svg-page__hint" id="svg-quality-hint" popover="auto" role="dialog" aria-label="Quality"></p>
<section id="svg-result" data-state="idle" aria-busy="false" aria-label="Result">
<div class="svg-page__view" id="svg-view" data-empty="Your SVG appears here."></div>
<p class="svg-page__info" id="svg-info" aria-live="polite"></p>
<p class="svg-page__message" id="svg-message" role="status" aria-atomic="true"></p>
<button type="button" class="settings-action-btn" id="svg-cancel" hidden>Cancel</button>
<button type="button" class="settings-action-btn" id="svg-save" disabled>Save SVG</button>
</section>
</main>
<footer>
<nav class="svg-page__links" aria-label="Rapier pages"><p>${pageLinks(PATH, escape)}</p></nav>
</footer>
</div>
<script type="application/json" id="svg-data">${jsonInScript(data)}</script>
<script type="application/json" id="svg-trace-worker">${jsonInScript(svgTraceWorkerSource())}</script>
<script>
(${script.toString()})();
</script>
</body>
</html>
`;
}

export async function writeSvgPage(root, out) {
	const html = await svgPage(root);
	await writeFile(join(out, page.file), html);
	return html;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
	const root = join(new URL('..', import.meta.url).pathname);
	const out = process.argv[2];
	if (!out) throw new Error('node tools/svg-page.mjs <site-directory>');
	const html = await writeSvgPage(root, out);
	console.log('svg.html ' + Buffer.byteLength(html) + ' bytes');
}
