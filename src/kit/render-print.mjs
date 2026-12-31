// SPDX-License-Identifier: MIT
import {collectPdfVectors} from './pdf-vectors.mjs';
import {pdfFontSources, waitForFonts} from './export-fonts.mjs';
import {printTypography} from './artifact-modules.mjs';
import {documentLanguage, pageSizeOf, paperForLanguage} from '../spec/document-settings.mjs';
import {applyPrintCapitals} from './print-capitals.mjs';
import {stripOneTerminator as _rapierWillStripOneTerminator} from '../agent/will.mjs';
import {quotedWillSpan} from '../spec/md-marks.mjs';
import {sourceForOthers} from '../spec/source-for-others.mjs';
import {PDF_SOURCE_DIGEST, pdfSourceDigest, _rapierPrintWillFont, _rapierPrintWillMetrics, _rapierPrintSlots, writeRasterPdf} from './pdf-source-digest.mjs';
import {deflate, needFrameYield, pause} from './render-work.mjs';
const RAPIER_WILL_SENTINEL_MARK = '⁣';
// SPDX-License-Identifier: MIT
function createPrintRenderer(runtime) {
  const {Node, _rapierWillParse, crypto, document, globalThis} = runtime;
function _rapierWillSentinelPlan(canonical, kind) {
	if (kind !== 'markdown') return null;
	const source = String(canonical == null ? '' : canonical);
	const will = _rapierWillParse(source);
	if (!will.present) return null;
	const sentinel = RAPIER_WILL_SENTINEL_MARK + 'WILL#' + crypto.randomUUID() + ':';
	const markers = [];
	let out = '', cursor = 0;
	for (const block of will.blocks) {
		out += source.slice(cursor, block.start);
		markers.push(_rapierWillStripOneTerminator(source.slice(block.start, block.end)));
		out += '\n\n' + sentinel + (markers.length - 1) + RAPIER_WILL_SENTINEL_MARK + '\n\n';
		cursor = block.end;
	}
	return { canonical: out + source.slice(cursor), markers, sentinel };
}




function _rapierPrintWillAdmit(canonical, plan) {
	const quoted = quotedWillSpan(canonical, _rapierWillParse(canonical).blocks.map(block => [block.start, block.end]));
	if (quoted && quoted.where === 'frontmatter') throw _rapierPrintWillLost('a marker stands in the front matter, which is not on the printed page', 'Take it out of the front matter');
	if (quoted) throw _rapierPrintWillLost('a marker stands inside other content, where a reader of the PDF\'s text could not tell it from a carried marker', 'Take the quoted marker out');
	for (const marker of plan.markers) {
		const bad = /[\u0000\u0009\u000a\u000c\u000d\u1df8\u202b]/.exec(marker);
		if (bad) throw _rapierPrintWillLost('U+' + bad[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + ' in a marker cannot be read back from a PDF', 'Take it out of the marker');
	}
	if (new Set(plan.markers.flatMap(marker => Array.from(marker))).size > 65000) throw _rapierPrintWillLost('the markers use more distinct characters than a font can hold', 'Shorten them');
}


function _rapierPrintWillPlace(root, plan) {
	const lost = () => { throw _rapierPrintWillLost('a marker stands inside other content, where a reader of the PDF\'s text could not tell it from a carried marker', 'Take the quoted marker out'); };
	const measure = _rapierPrintWillMetrics(plan.markers);
	const tokens = new Map(plan.markers.map((marker, index) => [plan.sentinel + index + RAPIER_WILL_SENTINEL_MARK, index]));
	const rows = [];
	for (const paragraph of root.querySelectorAll('p')) {
		const index = tokens.get(paragraph.textContent);
		if (index !== undefined) rows.push({ paragraph, index });
	}
	if (rows.length !== plan.markers.length || rows.some((row, at) => row.index !== at)) lost();
	const runs = [];
	for (const row of rows) {
		let before = row.paragraph.previousSibling;
		while (before && before.nodeType === Node.TEXT_NODE && !before.nodeValue.trim()) before = before.previousSibling;
		const last = runs.at(-1);
		if (last && before === last.at(-1).paragraph) last.push(row);
		else runs.push([row]);
	}
	const line = 'display:block;position:static;float:none;box-sizing:content-box;width:auto;height:0;min-height:0;margin:0;padding:0;border:0;overflow:visible;'
		+ 'white-space:pre;text-align:left;text-indent:0;text-transform:none;text-shadow:none;text-rendering:geometricPrecision;letter-spacing:0;word-spacing:0;hyphens:none;'
		+ 'font:' + measure.size + 'px/0 RapierWillCarrier,sans-serif;font-variant-ligatures:none;font-kerning:none;font-feature-settings:normal;'
		+ 'direction:ltr;unicode-bidi:normal;color:rgba(0,0,0,.0039);break-after:avoid;break-inside:avoid;user-select:none;pointer-events:none;';
	for (const run of runs) {
		const first = run[0].paragraph;
		const next = run.at(-1).paragraph.nextElementSibling;
		const carriers = run.map((row, at) => {
			const carrier = document.createElement('div');
			carrier.className = 'rapier-will-carrier';
			carrier.setAttribute('aria-hidden', 'true');
			carrier.style.cssText = line + (at ? 'padding-top:' + at * 3 + 'px;margin-bottom:-' + at * 3 + 'px;' : '');
			carrier.textContent = plan.markers[row.index];
			return carrier;
		});
		if (next && next.tagName === 'HR') {
			if (first.previousElementSibling || first.parentNode !== root) carriers[0].style.marginTop = 'var(--md-line)';
			next.style.marginTop = '0';
		}
		first.before(...carriers);
		for (const row of run) row.paragraph.remove();
	}
	if (String(root.textContent).includes(plan.sentinel)) lost();
}

function _rapierPrintWillLost(why, fix) {
	return new Error('WILL LOST — the PDF could not carry every Will marker: ' + why + '. ' + fix + ', or export HTML, which keeps the source exact.');
}

function _rapierPrintWillPageCss() {
	const last = '.rapier-will-carrier:not(:has(~:not(.rapier-will-carrier)))';
	return '@media print{\n'
		+ '.md-render>:not(.rapier-will-carrier,h1,h2,h3,h4,h5,h6)+' + last + '{margin-top:calc(-1 * var(--md-line) - 4px)!important}\n'
		+ '.md-render>:is(h1,h2,h3,h4,h5,h6)+' + last + '{margin-top:calc(-1 * var(--md-line) / 2 - 4px)!important}\n'
		+ '}';
}

const CAPTURE_EDGE = 4096, CAPTURE_PIXELS = 4 * 1024 * 1024, FILM_PAGES = 8;

function wrapMasks(main) {
	const doc = main.ownerDocument;
	for (const float of main.querySelectorAll('.rapier-wrap-picture')) {
		const image = float.querySelector('img'), layout = decodeURIComponent(image?.getAttribute('data-rapier-image-layout') || '');
		if (!image || !/\bwrap=around\b/.test(layout) || /\b(rotate|y)=/.test(layout) || image.dataset.rapierContour?.endsWith('-box')) continue;
		if (/^(inset|polygon)\(/.test(float.style.getPropertyValue('shape-outside'))) continue;
		const bounds = image.getBoundingClientRect(), width = Math.ceil(bounds.width), height = Math.ceil(bounds.height);
		float.style.removeProperty('shape-outside');
		if (!(width > 0 && height > 0) || width * height > 4e6) continue;
		const canvas = doc.createElement('canvas');
		canvas.width = width; canvas.height = height;
		try {
			const context = canvas.getContext('2d', {willReadFrequently: true});
			context.drawImage(image, 0, 0, width, height);
			const alpha = context.getImageData(0, 0, width, height).data;
			let clear = false;
			for (let index = 3; index < alpha.length && !clear; index += 4) clear = alpha[index] < 250;
			if (!clear) continue;
			float.style.setProperty('shape-outside', 'url("' + canvas.toDataURL('image/png') + '")');
			float.style.setProperty('shape-image-threshold', '0.1');
			float.style.setProperty('shape-margin', '1rem');
		} catch (_) {   }
	}
}

const REFUSALS = {
	visual_too_large: 'This document is too large for a PDF. Use Word or HTML, or split it.',
	visual_resources_unavailable: 'A picture or font could not be read for the PDF.',
	visual_capture_expired: 'The PDF took too long to draw. Try again, or split the document.',
	pdf_render_timeout: 'The PDF took too long to draw. Try again, or split the document.',
	pdf_render_unavailable: 'This browser could not draw the PDF.',
	pdf_page_geometry_invalid: 'The page size is not one a PDF can use.',
	pdf_text_glyph_limit: 'The PDF cannot hold this many different letters. Use Word or HTML.',
	pdf_template_border_unavailable: 'The page border could not be drawn.',
	document_changed: 'The document changed while the PDF was drawn. Try again.',
	export_too_large: 'The file is larger than the limit. Split the document.',
};

function sliceTallDrawings(main, pageHeight) {
	const document = main.ownerDocument;
	for (const svg of main.querySelectorAll('svg.rapier-native-flowchart, svg.rapier-diagram')) {
		const box = svg.getBoundingClientRect(), view = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
		if (!(box.height > pageHeight) || view.length !== 4 || !view.every(Number.isFinite) || !(view[2] > 0) || !(view[3] > 0)) continue;
		const unit = view[3] / box.height, windows = [];
		for (let offset = 0; offset < box.height; offset += pageHeight) {
			const shown = Math.min(pageHeight, box.height - offset), part = svg.cloneNode(true);
			part.setAttribute('viewBox', [view[0], view[1] + offset * unit, view[2], shown * unit].join(' '));
			part.setAttribute('preserveAspectRatio', 'xMidYMin meet');
			part.style.setProperty('width', box.width + 'px', 'important'); part.style.setProperty('height', shown + 'px', 'important');
			part.style.setProperty('break-before', 'column', 'important'); part.style.setProperty('break-inside', 'avoid', 'important');
			windows.push(part);
		}
		svg.replaceWith(...windows);
	}
}

async function _rapierPrintInkPages(root, main, width, count, pause) {
	const origin = main.getBoundingClientRect(), pages = new Uint8Array(count);
	let blocks = new Map();
	const view = root.ownerDocument.defaultView, clear = color => /^(?:transparent|rgba\(.*, 0\))$/.test(color);
	const drawn = /^(?:img|picture|video|audio|canvas|iframe|object|embed|input|button|select|textarea|progress|meter|hr|fieldset|legend|summary)$/;
	const boxed = style => !clear(style.backgroundColor) || style.backgroundImage !== 'none' || style.boxShadow !== 'none' || style.outlineStyle !== 'none' ||
		['Top', 'Right', 'Bottom', 'Left'].some(side => style['border' + side + 'Style'] !== 'none' && Number.parseFloat(style['border' + side + 'Width']) > 0);
	const inked = (element, style) => {
		if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || drawn.test(element.localName)) return true;
		if (boxed(style) || style.textDecorationLine !== 'none' || style.filter !== 'none' || style.maskImage !== 'none' || style.columnRuleStyle !== 'none') return true;
		if (!clear(style.webkitTextFillColor) && Array.from(element.childNodes).some(node => node.nodeType === 3 && node.data.trim())) return true;
		if (style.display.includes('list-item')) {
			const marker = view.getComputedStyle(element, '::marker');
			if ((style.listStyleType !== 'none' || style.listStyleImage !== 'none') && !clear(marker.webkitTextFillColor)) return true;
		}
		return ['::before', '::after'].some(name => {
			const part = view.getComputedStyle(element, name);
			return !['none', 'normal'].includes(part.content) && part.visibility === 'visible' && part.display !== 'none' &&
				(boxed(part) || part.textDecorationLine !== 'none' || !/^(["'])\s*\1$/.test(part.content) && !clear(part.webkitTextFillColor));
		});
	};
	for (const element of [root, ...root.querySelectorAll('*')]) {
		if (pause && needFrameYield(2.5)) await pause();
		const style = view.getComputedStyle(element);
		if (style.visibility !== 'visible' || style.display === 'none' || !inked(element, style)) continue;
		if (style.display === 'contents') return {pages: pages.fill(1), blocks: null};
		let block = element;
		while (block && block.parentElement !== main) block = block.parentElement;
		if (!block || ['::before', '::after'].some(name => /\bcounters?\((?!list-item\))/.test(view.getComputedStyle(element, name).content))) blocks = null;
		const far = style.boxShadow !== 'none' || style.textShadow !== 'none' || style.filter !== 'none' ||
			['::before', '::after'].some(name => !['none', 'normal'].includes(view.getComputedStyle(element, name).content));
		const reach = (far ? width : 8) + Math.max(0, element.scrollWidth - element.clientWidth);
		for (const box of element.getClientRects()) {
			const first = Math.max(0, Math.floor((box.left - origin.left - reach) / width)), last = Math.min(count - 1, Math.floor((box.right - origin.left + reach) / width));
			for (let page = first; page <= last; page++) pages[page] = 1;
			const span = blocks?.get(block);
			if (span) { span[0] = Math.min(span[0], first); span[1] = Math.max(span[1], last); } else blocks?.set(block, [first, last]);
		}
	}
	return {pages, blocks};
}

async function _rapierWritePrintPdf({root, css, fontCss = '', canonical, docKind = 'markdown', bom = false, filename, title, settings, templatePage = null}, {capture, signal, current, maxBytes = 8 * 1024 * 1024, film, ink, work = null} = {}) {
	const refuse = code => { throw Object.assign(new Error(code), {code}); };
	const spoken = error => {
		const code = error?.code || error?.message, words = REFUSALS[code];
		return words && error.message !== words ? Object.assign(new Error(words), {code}) : error;
	};
	const check = () => {
		if (signal?.aborted) refuse('cancelled');
		if (current?.() === false) refuse('document_changed');
	};
	if (!root?.ownerDocument || typeof capture !== 'function') refuse('pdf_render_unavailable');
	if (docKind === 'markdown') canonical = sourceForOthers(canonical);
	const paper = settings?.papersize || (templatePage ? pageSizeOf(settings) : paperForLanguage(root.ownerDocument.defaultView?.navigator?.language));
	const width = paper.width / 20, height = paper.height / 20;
	const margins = Object.fromEntries(['top', 'right', 'bottom', 'left'].map(side =>
		[side, settings?.geometry ? settings.geometry[side] / 20 : (side === 'top' ? 12 : 14) * 72 / 25.4]));
	const bodyWidth = Math.floor((width - margins.left - margins.right) * 4 / 3);
	const bodyHeight = Math.floor((height - margins.top - margins.bottom) * 4 / 3);
	if (bodyWidth < 1 || bodyHeight < 1) refuse('pdf_page_geometry_invalid');
	const tiled = bodyWidth > CAPTURE_EDGE || bodyHeight > CAPTURE_EDGE || bodyWidth * bodyHeight > CAPTURE_PIXELS;
	if (work && needFrameYield(1.5)) await pause(work);
	const frame = document.createElement('iframe');
	let vectors, backdrop = null, nativeGlyphs, filmSession, typography;
	const omitted = [];
	let rejectAbort;
	const aborted = new Promise((_, reject) => { rejectAbort = reject; });
	aborted.catch(() => {});
	const abort = () => rejectAbort(Object.assign(new Error('cancelled'), {code: 'cancelled'}));
	signal?.addEventListener('abort', abort, {once: true});
	const step = async work => {
		check();
		let timer;
		try {
			const timeout = new Promise((_, reject) => {
				timer = setTimeout(() => reject(Object.assign(new Error('pdf_render_timeout'), {code: 'pdf_render_timeout'})), 15000);
			});
			const value = await Promise.race([work, aborted, timeout]); check(); return value;
		} finally { clearTimeout(timer); }
	};
	frame.setAttribute('aria-hidden', 'true');
	frame.style.cssText = `position:fixed;left:-100000px;top:0;width:${bodyWidth}px;height:${bodyHeight}px;border:0;pointer-events:none`;
	document.body.append(frame);
	try {
		check();
		const into = frame.contentDocument;
		if (!into?.body) refuse('pdf_render_unavailable');
		into.open(); into.write('<!doctype html><html><head></head><body></body></html>'); into.close();
		into.documentElement.setAttribute('data-rapier-theme', 'light');
		into.documentElement.setAttribute('lang', documentLanguage(settings, document.defaultView?.navigator?.language));
		into.documentElement.setAttribute('data-highlights', document.documentElement.getAttribute('data-highlights') || 'standard');
		into.body.className = 'light';
		const sheet = into.createElement('style'); sheet.textContent = String(css || ''); into.head.append(sheet);
		const printRules = [];
		const collect = rules => {
			for (const rule of rules) {
				if (rule.media?.mediaText === 'print') printRules.push(...Array.from(rule.cssRules, item => item.cssText));
				else if (rule.cssRules && !rule.media) collect(rule.cssRules);
			}
		};
		collect(sheet.sheet.cssRules);
		const printed = into.createElement('style');
		printed.textContent = printRules.join('\n') + `\nhtml,body{width:${bodyWidth}px!important;height:${bodyHeight}px!important;margin:0!important;padding:0!important;overflow:visible!important}\nmain img:not([data-rapier-html]){max-height:${bodyHeight}px!important;object-fit:contain}\nmain ol>li[data-rapier-print-ends]::after{bottom:0!important}`;
		into.head.append(printed);
		const surface = into.createElement('div'), strip = into.createElement('div');
		surface.style.cssText = `width:${bodyWidth}px;height:${bodyHeight}px;overflow:hidden;position:relative;background:#fff`;
		strip.style.cssText = `width:${bodyWidth}px;height:${bodyHeight}px;position:relative`;
		if (work && needFrameYield(1.5)) await pause(work);
		const main = root.querySelector('main');
		if (!main) refuse('pdf_render_unavailable');
		if (templatePage) for (const image of main.querySelectorAll('img')) if (image.getAttribute('src') === templatePage.url) (image.closest('p,figure') || image).remove();
		main.setAttribute('data-md-theme', 'light');
		let detailsCount = 0;
		for (const details of main.querySelectorAll('details')) {
			if (work && (++detailsCount & 31) === 0 && needFrameYield(2.5)) await pause(work);
			details.open = true;
		}
		const decodeImages = async () => {
			let decodedCount = 0;
			for (const image of main.querySelectorAll('img')) {
				if (work && (++decodedCount & 3) === 0 && needFrameYield(2.5)) await pause(work);
				image.loading = 'eager';
				try { await step(image.decode()); }
				catch (error) {
					if (error?.name !== 'EncodingError') throw error;
					const source = image.getAttribute('src') || '';
					omitted.push(source.startsWith('data:') ? image.getAttribute('alt') || 'a picture' : source.slice(0, 120));
					const holder = image.closest('p,figure');
					image.remove();
					if (holder && !holder.textContent.trim() && !holder.querySelector('img,svg,math,table,pre')) holder.remove();
				}
			}
		};
		strip.append(root); surface.append(strip); into.body.append(surface);
		main.getBoundingClientRect();
		if (fontCss) await step(waitForFonts(main, {fontCss, css, settings, work}));
		await step(into.fonts.ready);
		await decodeImages();
		if (typeof film !== 'function') refuse('pdf_render_unavailable');
		for (const [name, value] of Object.entries({width: bodyWidth + 'px', height: bodyHeight + 'px',
			'max-width': 'none', 'min-height': '0', padding: '0', margin: '0', overflow: 'visible',
			'column-width': bodyWidth + 'px', 'column-gap': '0', 'column-count': 'auto', 'column-fill': 'auto', 'overflow-wrap': 'break-word', background: 'none'}))
			main.style.setProperty(name, value, 'important');
		const printView = into.defaultView;
		for (const image of main.querySelectorAll('img:not([data-rapier-html])')) {
			const block = image.closest('figure,p') || image;
			let reserve = 0;
			for (const cap of block.querySelectorAll('figcaption')) {
				const cs = printView.getComputedStyle(cap);
				reserve += cap.getBoundingClientRect().height + (Number.parseFloat(cs.marginTop) || 0) + (Number.parseFloat(cs.marginBottom) || 0);
			}
			for (let prev = block.previousElementSibling; prev && /^H[1-6]$/.test(prev.tagName); prev = prev.previousElementSibling) {
				const ps = printView.getComputedStyle(prev);
				reserve += prev.getBoundingClientRect().height + (Number.parseFloat(ps.marginTop) || 0) + (Number.parseFloat(ps.marginBottom) || 0);
			}
			for (let outer = block.parentElement; outer && outer !== main; outer = outer.parentElement) {
				const os = printView.getComputedStyle(outer);
				for (const edge of ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']) reserve += Number.parseFloat(os[edge]) || 0;
			}
			if (reserve > 0) {
				const bs = printView.getComputedStyle(block);
				reserve += (Number.parseFloat(bs.marginTop) || 0) + (Number.parseFloat(bs.marginBottom) || 0) + (Number.parseFloat(bs.paddingTop) || 0) + (Number.parseFloat(bs.paddingBottom) || 0) + 8;
				const limit = Math.floor(bodyHeight - reserve);
				if (limit > bodyHeight * 0.4 && image.getBoundingClientRect().height > limit) image.style.setProperty('max-height', limit + 'px', 'important');
			}
		}
		const customFonts = pdfFontSources(fontCss), customFamilies = new Set(customFonts.map(face => face.family.toLowerCase()));
		const glyphOptions = {width: bodyWidth, check, work,
			prepareFont: globalThis.RapierExportFonts?.preparePdfFont && ((bytes, text, style, face) =>
				globalThis.RapierExportFonts.preparePdfFont(bytes, text, style, face, {subset: globalThis.RapierFontSubsetPlugin?.subset, work})),
			systemFonts: globalThis.RapierExportFonts?.systemPdfFonts,
			maskFont: globalThis.RapierExportFonts?.maskPdfFont,
			faces: [...customFonts, ...(globalThis.RapierDocxFonts?.DOCX_FONTS || []).filter(face => !customFamilies.has(face.family.toLowerCase())),
				...pdfFontSources(css).filter(face => !customFamilies.has(face.family.toLowerCase()))]};
		const collectPdfGlyphs = runtime.collectPdfGlyphs || globalThis.RapierExportFonts.collectPdfGlyphs;
		let imageBytes = 0;
		const deflateBatch = async list => {
			if (work && typeof globalThis._rapierExportWorkerCall === 'function') {
				const copies = list.map(b => b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : new Uint8Array(b));
				const res = await step(globalThis._rapierExportWorkerCall('deflate', {buffers: copies}, copies.map(b => b.buffer), work));
				for (const packed of res.buffers) {
					imageBytes += packed.byteLength;
					if (imageBytes > maxBytes) refuse('export_too_large');
				}
				return res.buffers;
			}
			const out = [];
			for (const b of list) {
				const packed = await step(deflate(b));
				imageBytes += packed.byteLength;
				if (imageBytes > maxBytes) refuse('export_too_large');
				out.push(packed);
			}
			return out;
		};
		const packPair = async (targetPages, rgb, alpha = null) => {
			const packed = await deflateBatch(alpha ? [rgb, alpha] : [rgb]);
			targetPages.push({rgb: packed[0], ...(alpha && {alpha: packed[1]})});
		};
		const prepareDomConstraints = async () => {
			let n = 0;
			for (const node of [main, ...main.querySelectorAll('*')]) {
				if (work && (++n & 7) === 0 && needFrameYield(2.5)) await pause(work);
				const style = into.defaultView.getComputedStyle(node);
				if (!node.closest('.rapier-will-carrier') && ['absolute', 'fixed'].includes(style.position) && /^rect\(/.test(style.clip)) {
					const box = style.clip.slice(5, -1).trim().split(/[,\s]+/).map(Number.parseFloat);
					if (box.length === 4 && box.every(Number.isFinite) && (box[1] <= box[3] || box[2] <= box[0])) {
						node.style.setProperty('display', 'none', 'important'); continue;
					}
				}
				for (const name of ['break-before', 'break-after', 'break-inside']) {
					const value = style.getPropertyValue(name);
					if (value.includes('page')) node.style.setProperty(name, value.replace('page', 'column'), 'important');
				}
			}
		};
		const fitMath = async () => {
			if (!globalThis.RapierMath?.fit) return;
			const wraps = Array.from(main.querySelectorAll('.math-display-wrap'));
			if (wraps.length <= 4 || !work) { globalThis.RapierMath.fit(main); return; }
			for (const wrap of wraps) {
				if (needFrameYield(2.5)) await pause(work);
				globalThis.RapierMath.fit(wrap.parentElement === main ? wrap : main);
				if (wrap.parentElement !== main) break;
			}
		};
		const captureStripPages = async (winCount, underlay, targetPages) => {
			strip.style.width = winCount * bodyWidth + 'px';
			strip.style.transform = 'none';
			const along = done => .82 + .03 * done / winCount;
			if (underlay) surface.style.setProperty('background', 'transparent');
			else surface.style.setProperty('background', '#fff');
			const ink = tiled ? null : await _rapierPrintInkPages(root, main, bodyWidth, winCount, work && (() => pause(work))), inked = ink?.pages;
			if (inked && !inked.includes(1)) { for (let page = 0; page < winCount; page++) targetPages.push({tiles: []}); return; }
			const places = list => { const origin = main.getBoundingClientRect(); return list.map(block => { const boxes = block.getClientRects();
				return boxes.length ? [boxes[0], boxes[boxes.length - 1]].map(box => ({x: box.left - origin.left, y: box.top - origin.top})) : null; }); };
			const blocks = ink?.blocks && Array.from(main.children), at = blocks && places(blocks), pageOf = place => Math.floor((place.x + .01) / bodyWidth);
			let pendingFilm = null, abandonFilm = false, localFilm = null, from = 0, until = 0;
			const openFilm = async first => {
				localFilm?.close?.(); localFilm = null; from = 0; until = winCount;
				if (blocks) {
					until = Math.min(winCount, first + FILM_PAGES);
					const held = [...blocks.keys()].filter(n => { const span = ink.blocks.get(blocks[n]); return span && span[0] < until && span[1] >= first; });
					let start = held[0];
					for (let n = start - 1; n >= 0 && (!at[n] || pageOf(at[n][1]) >= pageOf(at[held[0]][0])); n--) if (at[n]) start = n;
					const kept = blocks.slice(start, held.at(-1) + 1), top = at[start][0].y, space = into.createElement('div');
					from = pageOf(at[start][0]);
					space.style.cssText = `display:block!important;margin:0;padding:0;border:0;height:${top}px`;
					main.replaceChildren(space, ...kept);
					space.style.marginBottom = top - places([kept[0]])[0][0].y + 'px';
					if (places(kept).some((now, n) => now?.some((place, end) => { const was = at[start + n][end];
						return Math.abs(was.x - from * bodyWidth - place.x) > .5 || Math.abs(was.y - place.y) > .5; }))) {
						main.replaceChildren(...blocks); from = 0; until = winCount;
					}
				}
				strip.style.width = (until - from) * bodyWidth + 'px';
				localFilm = await step(Promise.resolve(film({root: surface, signal, current, frame: {width: (until - from) * bodyWidth, height: bodyHeight}})).then(session => {
					if (abandonFilm) session?.close?.(); else pendingFilm = session;
					return session;
				}));
				pendingFilm = null;
			};
			try {
				if (tiled) await openFilm(0);
				let share = Math.max(1, Math.min(Math.floor(CAPTURE_EDGE / bodyWidth), Math.floor(CAPTURE_PIXELS / (bodyWidth * bodyHeight))));
				const tileWidth = Math.min(bodyWidth, CAPTURE_EDGE), tileHeight = Math.min(bodyHeight, CAPTURE_EDGE, Math.floor(CAPTURE_PIXELS / tileWidth));
				for (let index = 0; tiled && index < winCount; index++) {
					const tiles = [];
					for (let y = 0; y < bodyHeight; y += tileHeight) for (let x = 0; x < bodyWidth; x += tileWidth) {
						check();
						if (work && needFrameYield(2.5)) await pause(work, along(index));
						const w = Math.min(tileWidth, bodyWidth - x), h = Math.min(tileHeight, bodyHeight - y);
						const shot = await step(localFilm.raster({x: index * bodyWidth + x, y, width: w, height: h}, {transparent: underlay}));
						if (shot?.width !== w || shot?.height !== h || !(shot.rgb instanceof Uint8Array) || underlay && !(shot.alpha instanceof Uint8Array)) refuse('pdf_render_unavailable');
						await packPair(targetPages, shot.rgb, shot.alpha);
						shot.rgb = shot.alpha = null;
						tiles.push({...targetPages.pop(), x, y, width: w, height: h});
					}
					targetPages.push({tiles});
				}
				for (let first = 0; !tiled && first < winCount;) {
					check();
					if (work && needFrameYield(2.5)) await pause(work, along(first));
					if (!inked[first]) { targetPages.push({tiles: []}); first++; continue; }
					if (first >= until) await openFilm(first);
					let span = Math.min(share, until - first);
					while (!inked[first + span - 1]) span--;
					try {
						const shot = await step(localFilm.raster({x: (first - from) * bodyWidth, y: 0, width: span * bodyWidth, height: bodyHeight}, {transparent: underlay}));
						if (shot?.width !== span * bodyWidth || shot?.height !== bodyHeight || !(shot.rgb instanceof Uint8Array) || underlay && !(shot.alpha instanceof Uint8Array)) refuse('pdf_render_unavailable');
						if (span === 1) await packPair(targetPages, shot.rgb, shot.alpha);
						else {
							const row = bodyWidth * 3, batchBuffers = [], hasAlpha = !!shot.alpha;
							for (let offset = 0; offset < span; offset++) {
								if (work && needFrameYield(2.5)) await pause(work);
								const rgb = new Uint8Array(bodyWidth * bodyHeight * 3), alpha = hasAlpha ? new Uint8Array(bodyWidth * bodyHeight) : null;
								for (let y = 0; y < bodyHeight; y++) {
									const from = (y * shot.width + offset * bodyWidth) * 3;
									rgb.set(shot.rgb.subarray(from, from + row), y * row);
									if (alpha) alpha.set(shot.alpha.subarray(y * shot.width + offset * bodyWidth, y * shot.width + (offset + 1) * bodyWidth), y * bodyWidth);
								}
								batchBuffers.push(rgb);
								if (alpha) batchBuffers.push(alpha);
							}
							const deflated = await deflateBatch(batchBuffers);
							for (let offset = 0, bi = 0; offset < span; offset++) {
								const rgb = deflated[bi++], alpha = hasAlpha ? deflated[bi++] : null;
								targetPages.push({rgb, ...(alpha && {alpha})});
							}
						}
						shot.rgb = shot.alpha = null;
					} catch (error) {
						if (error?.code === 'visual_too_large' && span > 1) { share = Math.ceil(span / 2); continue; }
						throw error;
					}
					first += span;
				}
			} catch (error) {
				abandonFilm = true;
				pendingFilm?.close?.();
				pendingFilm = null;
				throw error;
			} finally {
				localFilm?.close?.();
			}
		};

		const pages = [];
		let count = 0;

		sliceTallDrawings(main, bodyHeight);
		wrapMasks(main);
		check();
		await prepareDomConstraints();
		await fitMath();
		if (work && needFrameYield(4)) await pause(work);
		applyPrintCapitals(main);
		typography = printTypography(main, globalThis.RapierArtifactLayoutDependencies);
		typography?.apply(main, {all: true});
		ink?.(main);
		count = Math.max(1, Math.ceil((main.scrollWidth - 1) / bodyWidth));
		if (!Number.isSafeInteger(count)) refuse('pdf_page_geometry_invalid');
		for (const item of main.querySelectorAll('ol>li:not(:last-child)')) {
			const own = item.getClientRects(), next = item.nextElementSibling.getClientRects();
			if (own.length && next.length && Math.round((next[0].left - own[own.length - 1].left) / bodyWidth) > 0) item.setAttribute('data-rapier-print-ends', '');
		}
		nativeGlyphs = await collectPdfGlyphs(main, {...glyphOptions, along: done => .15 + .55 * done});
		const textPages = await _rapierPrintTextPages(main, bodyWidth, count, check, undefined, nativeGlyphs.nodes, nativeGlyphs.markers, work, done => .7 + .12 * done);
		const linkPages = _rapierPrintLinkPages(main, bodyWidth, bodyHeight, count);
		vectors = await collectPdfVectors(main, {width: bodyWidth, height: bodyHeight, count, capture, signal, current, check, maxBytes, underlay: true, work,
			sanitizeSvg: globalThis.RapierImageAssets?.sanitizeSvgText,
			collectText: r => collectPdfGlyphs(r, {...glyphOptions, origin: main.getBoundingClientRect()})});
		for (const {root: textRoot, original, text: vText} of vectors.textRoots) {
			const held = await _rapierPrintTextPages(textRoot, bodyWidth, count, check, main.getBoundingClientRect(), vText?.nodes, null, work);
			for (const part of vText?.painted || []) nativeGlyphs.painted.push(part);
			for (const [page, runs] of held.entries()) {
				const at = textPages[page].findIndex(run => run.imageRoot === original);
				if (at >= 0) textPages[page].splice(at, 1, ...runs); else textPages[page].push(...runs);
			}
		}
		const vectorPages = vectors.pages, painted = nativeGlyphs.painted;
		nativeGlyphs.nodes.clear(); nativeGlyphs.markers.clear(); vectors.textRoots.length = 0;
		const underlay = vectors.pages.some(items => items.some(drawing => drawing.under));
		await captureStripPages(count, underlay, pages);
		check();
		if (templatePage) {
			const sheetWidth = Math.round(width * 4 / 3), sheetHeight = Math.round(height * 4 / 3);
			const holder = into.createElement('div'), picture = into.createElement('img');
			holder.style.cssText = `position:fixed;left:0;top:0;width:${sheetWidth}px;height:${sheetHeight}px;pointer-events:none`;
			picture.style.cssText = 'display:block;width:100%;height:100%'; picture.src = templatePage.url;
			holder.append(picture); into.body.append(holder);
			await step(picture.decode());
			backdrop = await collectPdfVectors(holder, {width: sheetWidth, height: sheetHeight, count: 1, capture, signal, current, check, maxBytes,
				sanitizeSvg: globalThis.RapierImageAssets?.sanitizeSvgText, pictures: true});
			if (!backdrop.pages[0].length) refuse('pdf_template_border_unavailable');
		}
		let bytes;
		if (work) await pause(work, .85);
		if (work && typeof globalThis._rapierExportWorkerCall === 'function') {
			const lang = documentLanguage(settings, document.defaultView?.navigator?.language);
			backdrop?.restore(); vectors?.restore(); nativeGlyphs?.restore(); nativeGlyphs = null;
			typography?.retire(into); typography = null; into.body.textContent = ''; frame.remove();
			const fontMap = new Map(), fonts = [];
			const fontIdOf = f => {
				if (!f) return null;
				if (fontMap.has(f)) return fontMap.get(f);
				const id = fonts.length;
				fontMap.set(f, id);
				fonts.push({
					outline: f.outline || null, cids: f.cids || null, type3: !!f.type3, units: f.units,
					weight: f.weight, italic: !!f.italic, italicAngle: f.italicAngle || 0,
					ascent: f.ascent, descent: f.descent, capHeight: f.capHeight, bbox: f.bbox,
					commands: f.commands || null, bytes: f.bytes ? new Uint8Array(f.bytes) : null,
					spaceGlyph: typeof f.glyph === 'function' ? f.glyph(32) : 0,
					asset: {subset: !!f.asset?.subset, postscriptName: f.asset?.postscriptName || null, family: f.asset?.family || '', style: f.asset?.style || ''},
				});
				return id;
			};
			const imageMap = new Map(), sharedImages = [];
			const serializeDrawings = list => (list || []).map(d => ({
				x: d.x, clip: d.clip, ...(d.under && {under: true}),
				sequence: d.sequence.map(piece => {
					if (!piece.image) return piece;
					let imageId = imageMap.get(piece.image);
					if (imageId === undefined) {
						imageId = sharedImages.length;
						imageMap.set(piece.image, imageId);
						sharedImages.push({width: piece.image.width, height: piece.image.height, rgb: new Uint8Array(piece.image.rgb), alpha: new Uint8Array(piece.image.alpha)});
					}
					return {x: piece.x, y: piece.y, width: piece.width, height: piece.height, imageId};
				}),
			}));
			const serializedBackdrop = backdrop?.pages?.[0] ? serializeDrawings(backdrop.pages[0]) : null;
			backdrop = null;
			const serializedVectors = vectorPages.map((v, i) => { vectorPages[i] = null; return serializeDrawings(v); });
			vectors = null;
			for (let pi = 0; pi < textPages.length; pi++) {
				if (work && (pi & 7) === 0 && needFrameYield(2.5)) await pause(work);
				for (const run of textPages[pi]) {
					run.imageRoot = undefined;
					if (run.parts) for (const part of run.parts) {
						part.fontId = fontIdOf(part.font);
						part.font = undefined;
					}
				}
			}
			const transfers = [];
			for (const pg of pages) for (const tile of pg.tiles || [pg]) {
				if (tile.rgb?.byteOffset === 0 && tile.rgb.byteLength === tile.rgb.buffer.byteLength) transfers.push(tile.rgb.buffer);
				if (tile.alpha?.byteOffset === 0 && tile.alpha.byteLength === tile.alpha.buffer.byteLength) transfers.push(tile.alpha.buffer);
			}
			for (const f of fonts) if (f.bytes) transfers.push(f.bytes.buffer);
			for (const im of sharedImages) transfers.push(im.rgb.buffer, im.alpha.buffer);
			const out = await globalThis._rapierExportWorkerCall('pdf-write', {
				pages, textPages, linkPages, vectorPages: serializedVectors, backdrop: serializedBackdrop,
				fonts, sharedImages, bom, filename, title, lang, width, height, margins,
				pixelWidth: bodyWidth, pixelHeight: bodyHeight, pageNumbers: settings?.pagestyle === 'plain',
				maxBytes, digestPlaceholder: PDF_SOURCE_DIGEST,
			}, transfers, work, canonical);
			pages.length = textPages.length = linkPages.length = serializedVectors.length = 0;
			bytes = out.bytes;
		} else {
			const text = textPages.flatMap(page => page.map(run => run.text));
			const glyphs = new Set();
			for (const line of text) for (const character of line) {
				glyphs.add(character);
				if (glyphs.size > 65000) refuse('pdf_text_glyph_limit');
			}
			const font = _rapierPrintWillFont(text, 500);
			bytes = await writeRasterPdf({pages, textPages, linkPages, vectorPages, canonical, bom, filename, title,
				lang: documentLanguage(settings, document.defaultView?.navigator?.language), font, width, height, margins, backdrop: backdrop?.pages[0] || null,
				pixelWidth: bodyWidth, pixelHeight: bodyHeight, pageNumbers: settings?.pagestyle === 'plain', maxBytes, check});
		}
		check();
		return {bytes, pages: count, painted, omitted};
	} catch (error) { throw spoken(error); }
	finally { filmSession?.close(); backdrop?.restore(); vectors?.restore(); nativeGlyphs?.restore(); typography?.retire(frame.contentDocument); signal?.removeEventListener('abort', abort); frame.remove(); }
}

async function _rapierPrintTextPages(main, pageWidth, count, check, origin = main.getBoundingClientRect(), nativeNodes = null, markerNodes = null, work = null, along = null) {
	const into = main.ownerDocument;
	const pages = Array.from({length: count}, () => []), walker = into.createTreeWalker(main, 5);
	const markerMetrics = _rapierPrintWillMetrics(Array.from(main.querySelectorAll('.rapier-will-carrier'), node => node.textContent));
	const markerLost = () => { throw _rapierPrintWillLost('a marker has no readable position on the page', 'Try another browser'); };
	const range = into.createRange(), segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
	let nodes = 0, operations = 0;
	for (let node; (node = walker.nextNode());) {
		const element = node.nodeType === 1 ? node : node.parentElement;
		if (work && (++nodes & 7) === 0 && needFrameYield(2.5)) { await pause(work, along?.(Math.min(1, Math.max(0, (element.getBoundingClientRect().left - origin.left) / pageWidth / count)))); check(); }
        if (node.nodeType === 1 && node.localName === 'img') {
            const rect = node.getBoundingClientRect(), page = Math.max(0, Math.min(count - 1, Math.floor((rect.left - origin.left + .01) / pageWidth)));
            const alt = (node.getAttribute('alt') || '').trim();
            pages[page].push({imageRoot: node, ...(alt && rect.width > 0 && rect.height > 0 ? {block: node, alt, x: rect.left - origin.left - page * pageWidth, y: rect.top - origin.top, width: rect.width, height: rect.height} : {}), text: '', parts: []});
        }
		const marker = markerNodes?.get(node);
		if (marker && marker.page < count) pages[marker.page].push({...marker, block: node, carrier: null, marker: true});
		const taskItem = node.nodeType === 1 && node.matches('input[type="checkbox"]') && node.closest('li');
		const taskParent = taskItem && node.parentElement;
		if (taskItem && taskParent.firstElementChild === node && (taskParent === taskItem || taskParent.localName === 'p' && taskParent.parentElement === taskItem && taskItem.firstElementChild === taskParent)) {
			const box = node.getBoundingClientRect(), style = into.defaultView.getComputedStyle(node);
			if (box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.visibility !== 'collapse') {
				const page = Math.max(0, Math.min(count - 1, Math.floor((box.left - origin.left + .01) / pageWidth)));
				const size = parseFloat(style.fontSize) || 16, width = Math.min(size, box.width), height = Math.min(size, box.height);
				const text = node.checked ? '[x] ' : '[ ] ', part = {text, x: box.left - origin.left - page * pageWidth + (box.width - width) / 2,
					y: box.top - origin.top + (box.height - height) / 2, width, height};
				pages[page].push({...part, parts: [part], block: taskItem, carrier: null, marker: true});
			}
		}
		const formula = node.nodeType === 1 && node.matches('.math-rendered[data-math-src]') && node.querySelector('svg');
		if (node.nodeType === 1 && !formula || node.nodeType === 3 && element.closest('.math-rendered[data-math-src]')) continue;
		let value;
		if (formula) {
			const encoded = node.getAttribute('data-math-src') || '';
			try { value = decodeURIComponent(encoded); } catch (_) { value = ''; }
			if (!value) {
				const mark = node.closest('.math-display-wrap') ? '$$' : '$';
				value = mark + (formula.getAttribute('aria-label') || '') + mark;
			}
		} else value = node.data;
		const style = into.defaultView.getComputedStyle(element);
		const carrier = element.closest('.rapier-will-carrier');
		if (style.visibility === 'hidden' || style.visibility === 'collapse') { if (carrier) markerLost(); continue; }
		const preserve = /pre|break-spaces/.test(style.whiteSpace);
		const block = element.closest('p,h1,h2,h3,h4,h5,h6,li,pre,td,th,figcaption,caption,blockquote,.math-display-wrap,.rapier-will-carrier') || element;
		const native = nativeNodes?.get(node);
		let characters = null;
		const pageOf = x => Math.max(0, Math.min(count - 1, Math.floor((x - origin.left + .01) / pageWidth)));
		const visit = (start, end, measured = null) => {
			if (++operations % 128 === 0) check();
			if (!formula) { range.setStart(node, start); range.setEnd(node, end); }
			const rects = measured ? measured.map(part => ({left: origin.left + part.page * pageWidth + part.x, right: origin.left + part.page * pageWidth + part.x + part.width,
				top: origin.top + part.y, bottom: origin.top + part.y + part.height, width: part.width, height: part.height})) :
				Array.from(formula ? [formula.getBoundingClientRect()] : range.getClientRects()).filter(rect => rect.height > 0 && (rect.width > 0 || carrier));
			if (!rects.length) { if (carrier) markerLost(); return; }
			const first = rects[0], page = pageOf(first.left);
			const oneLine = rects.every(rect => pageOf(rect.left) === page && pageOf(rect.width ? rect.right - .02 : rect.left) === page && Math.abs(rect.top - first.top) < .5);
			let middle = formula ? start : Math.floor((start + end) / 2);
			if (middle > start) middle = (characters ||= segmenter.segment(value)).containing(middle).index;
			const cluster = native?.find(item => item.start < middle && item.end > middle);
			if (cluster) middle = cluster.start > start ? cluster.start : cluster.end;
			if (!oneLine && middle > start && middle < end) { visit(start, middle); visit(middle, end); return; }
			let text = value.slice(start, end);
			if (!formula) text = (preserve ? text.replace(/\r\n?|\n/g, '') : text.replace(/[ \t\r\n\f]+/g, ' ')).replace(/\u00ad/g, '');
			if (!text && !native?.some(item => item.start >= start && item.end <= end && item.soft)) return;
			const x = Math.min(...rects.map(rect => rect.left)) - origin.left - page * pageWidth;
			const y = Math.min(...rects.map(rect => rect.top)) - origin.top;
			let right = Math.max(...rects.map(rect => rect.right)) - origin.left - page * pageWidth;
			if (carrier && right === x) right += Array.from(text).length * markerMetrics.advance * markerMetrics.size / 1000;
			const bottom = Math.max(...rects.map(rect => rect.bottom)) - origin.top;
			let formulaBaseline;
			if (formula && !node.closest('.math-display-wrap')) {
				const fStyle = into.defaultView.getComputedStyle(formula), rawAlign = fStyle.verticalAlign || '';
				const alignPx = rawAlign.endsWith('px') ? parseFloat(rawAlign) : rawAlign.endsWith('em') ? parseFloat(rawAlign) * (parseFloat(fStyle.fontSize) || parseFloat(style.fontSize) || 16) : NaN;
				if (Number.isFinite(alignPx)) formulaBaseline = bottom + alignPx;
			}
			let parts = native ? native.filter(item => item.start >= start && item.end <= end && item.text).map(item => ({...item, rtl: style.direction === 'rtl'}))
                : [{text, x, y, width: right - x, height: bottom - y, ...(formulaBaseline !== undefined ? {baseline: formulaBaseline} : {}), rtl: style.direction === 'rtl'}];
            if (native) {
                const joined = [];
                for (const part of parts) {
                    const last = joined.at(-1);
                    if (last && !last.font && !part.font) {
                        const right = Math.max(last.x + last.width, part.x + part.width);
                        last.x = Math.min(last.x, part.x); last.width = right - last.x;
                        last.text += part.text; last.end = part.end;
                    } else joined.push(part);
                }
                parts = joined;
            }
			const last = pages[page].at(-1);
			if (last && !formula && !last.math && !last.marker && last.block === block && last.carrier === carrier && Math.abs(last.y - y) < Math.max(2, Math.min(last.height, bottom - y) * .2)) {
				if (!preserve && last.text.endsWith(' ') && text.startsWith(' ') && parts.length) {
					const first = parts[0];
					if (first.text === ' ') parts.shift();
					else {const advance = first.width / Array.from(first.text).length; first.text = first.text.slice(1); first.x += advance; first.width -= advance;}
				}
				last.text = preserve ? last.text + text : (last.text + text).replace(/[ \t\r\n\f]+/g, ' ');
				last.parts.push(...parts);
				last.width = Math.max(last.x + last.width, right) - Math.min(last.x, x);
				last.height = Math.max(last.y + last.height, bottom) - Math.min(last.y, y);
				last.x = Math.min(last.x, x); last.y = Math.min(last.y, y);
			} else pages[page].push({text, x, y, width: right - x, height: bottom - y, block, carrier, math: !!formula, parts});
		};
		if (native) {
			const lines = [];
			for (const part of native) {
				const last = lines.at(-1);
				if (last && last[0].page === part.page && (Math.abs(last[0].y - part.y) < .5 || part.x >= last.at(-1).x - 1 && Math.min(last[0].y + last[0].height, part.y + part.height) - Math.max(last[0].y, part.y) > Math.min(last[0].height, part.height) * .5)) last.push(part);
				else lines.push([part]);
			}
			for (const line of lines) visit(line[0].start, line.at(-1).end, line);
		} else visit(0, value.length);
	}
	check();
	const pageHeight = origin.height;
	for (const page of pages) {
		let prev = null;
		for (const run of page) {
			if (run.carrier && prev && run.y + 0.25 < prev.y + prev.height * .8) {
				const next = Math.min(pageHeight - 0.5, prev.y + prev.height * .85);
				if (next > run.y) {
					const dy = next - run.y;
					run.y += dy;
					for (const part of run.parts || []) part.y += dy;
				}
			}
			prev = run;
		}
	}
	const ROLES = {TABLE: 'Table', TR: 'TR', TD: 'TD', TH: 'TH', UL: 'L', OL: 'L', LI: 'LI', BLOCKQUOTE: 'BlockQuote', P: 'P', PRE: 'Code', FIGCAPTION: 'Caption', CAPTION: 'Caption',
		IMG: 'Figure', H1: 'H1', H2: 'H2', H3: 'H3', H4: 'H4', H5: 'H5', H6: 'H6'};
	const bodies = new WeakMap(), labels = new WeakMap();
	const tags = (block, marker) => {
		const chain = [];
		for (let node = block; node && node !== main; node = node.parentElement)
			if (ROLES[node.tagName] || node === block && node.matches('.math-display-wrap,.rapier-will-carrier')) chain.unshift({node, role: node.tagName === 'P' && (node.classList.contains('rapier-table-caption') || node.classList.contains('rapier-figure-caption')) ? 'Caption' : ROLES[node.tagName] || 'P'});
		const out = [];
		chain.forEach((entry, at) => {
			const note = entry.node.localName === 'li' && entry.node.classList.contains('footnote-item');
			out.push(note ? {...entry, role: 'Note'} : entry);
			if (entry.node.localName !== 'li') return;
			const last = !chain.slice(at + 1).some(inner => inner.node.localName === 'li');
			if (marker && last) {
				if (!labels.has(entry.node)) labels.set(entry.node, {});
				out.push({node: labels.get(entry.node), role: 'Lbl'});
			}
			else if (!note) {
				if (!bodies.has(entry.node)) bodies.set(entry.node, {});
				out.push({node: bodies.get(entry.node), role: 'LBody'});
			}
		});
		return out;
	};
	const nodeIds = new WeakMap();
	let nextId = 1;
	const idOf = n => { let id = nodeIds.get(n); if (!id) nodeIds.set(n, id = nextId++); return id; };
	return pages.map(page => page.map(({block, carrier, ...run}) => ({...run, carrier: !!carrier, tags: tags(block, run.marker).map(t => ({node: idOf(t.node), role: t.role}))})));
}

function _rapierPrintLinkPages(main, width, height, count) {
	const origin = main.getBoundingClientRect(), pages = Array.from({length: count}, () => []);
	for (const anchor of main.querySelectorAll('a[href]')) {
		const href = anchor.getAttribute('href');
		if (!href || /^(?:javascript|vbscript|data):/i.test(href)) continue;
		let target;
		if (href.startsWith('#')) {
			let id; try { id = decodeURIComponent(href.slice(1)); } catch (_) { continue; }
			const node = main.ownerDocument.getElementById(id);
			if (!node || !main.contains(node)) continue;
			const box = node.getBoundingClientRect(), page = Math.floor((box.left - origin.left + .01) / width);
			if (page < 0 || page >= count) continue;
			target = {page, x: box.left - origin.left - page * width, y: box.top - origin.top};
		} else target = {uri: encodeURI(href).replace(/%25([a-f0-9]{2})/gi, '%$1')};
		for (const box of anchor.getClientRects()) {
			if (!(box.width > 0 && box.height > 0)) continue;
			const first = Math.max(0, Math.floor((box.left - origin.left + .01) / width));
			const last = Math.min(count - 1, Math.floor((box.right - origin.left - .01) / width));
			for (let page = first; page <= last; page++) {
				const x = Math.max(0, box.left - origin.left - page * width), y = Math.max(0, box.top - origin.top);
				const right = Math.min(width, box.right - origin.left - page * width), bottom = Math.min(height, box.bottom - origin.top);
				if (right > x && bottom > y) pages[page].push({x, y, width: right - x, height: bottom - y, target});
			}
		}
	}
	return pages;
}

  return {_rapierWillSentinelPlan, _rapierPrintWillAdmit, _rapierPrintWillFont, _rapierPrintWillMetrics, _rapierPrintWillPlace, _rapierPrintWillLost, _rapierPrintWillPageCss, _rapierWritePrintPdf};
}

export {createPrintRenderer, applyPrintCapitals, RAPIER_WILL_SENTINEL_MARK as sentinel};
