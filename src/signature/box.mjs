// SPDX-License-Identifier: AGPL-3.0-only
import {signingPenPath} from '../draw/pen-path.mjs';
import {
	documentAssets as parsedAssets, normalizeLabel, createAsset, appendAssetText,
	escapeImageAlt, decodeDataImageBytes, svgDataPrefix, referenceOccurs,
} from '../images/assets.mjs';
import {parseLayout, formatLayout, validLayout} from '../spec/md-layout.mjs';
import {fencedBlocks, blockText} from '../agent/text-surface.mjs';

export const DEFAULT_SIGNATURE_WIDTH = 320;
export const DEFAULT_SIGNATURE_HEIGHT = 110;
const MIN_WIDTH = 80, MAX_WIDTH = 1200;
const MIN_HEIGHT = 36, MAX_HEIGHT = 600;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const clampInt = (v, fallback, min, max) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};

function escapeXml(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function unescapeXml(value) {
	return String(value ?? '').replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (_, dec, hex, named) => {
		const point = dec ? Number(dec) : hex ? parseInt(hex, 16) : -1;
		if (point >= 0) return point <= 0x10ffff ? String.fromCodePoint(point) : _;
		return {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}[named] || '';
	});
}

export function normalizeSignatureStrokes(raw) {
	if (!Array.isArray(raw)) return [];
	const out = [];
	for (const stroke of raw.slice(0, 256)) {
		if (!Array.isArray(stroke) || stroke.length < 2) continue;
		const pts = [];
		for (const pt of stroke.slice(0, 4096)) {
			if (!Array.isArray(pt) || pt.length < 2) continue;
			const x = Number(pt[0]), y = Number(pt[1]);
			if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
			const row = [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
			if (pt.length > 2 && Number.isFinite(Number(pt[2]))) {
				row.push(Math.round(Number(pt[2]) * 10) / 10);
				if (pt.length > 3 && Number.isFinite(Number(pt[3]))) row.push(Math.round(Number(pt[3]) * 1000) / 1000);
			}
			pts.push(row);
		}
		if (pts.length >= 2) out.push(pts);
	}
	return out;
}

export function normalizeSignatureBox(input = {}) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
	const id = String(input.id || 'sig-1').trim();
	if (!ID_RE.test(id)) return null;
	const label = typeof input.label === 'string' ? input.label.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160) : '';
	const width = clampInt(input.width, DEFAULT_SIGNATURE_WIDTH, MIN_WIDTH, MAX_WIDTH);
	const height = clampInt(input.height, DEFAULT_SIGNATURE_HEIGHT, MIN_HEIGHT, MAX_HEIGHT);
	const strokes = normalizeSignatureStrokes(input.strokes);
	const paths = Array.isArray(input.paths) ? input.paths.filter(d => typeof d === 'string' && /^[Mm][\d\s.,+-QqTtLlCcZz]+$/.test(d)).slice(0, 256) : [];
	const hasInk = strokes.length > 0 || paths.length > 0;
	const signed = input.signed === false ? false : (Boolean(input.signed) || hasInk);
	const rawDate = typeof input.date === 'string' ? input.date.trim() : '';
	const date = signed ? (DATE_RE.test(rawDate) ? rawDate : '') : '';
	const signer = signed && typeof input.signer === 'string' ? input.signer.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
	return {
		v: 1,
		id,
		label,
		width,
		height,
		signed,
		date,
		...(signer ? {signer} : {}),
		...(signed && input.unconfirmed === true ? {unconfirmed: true} : {}),
		strokes: signed ? strokes : [],
		...(signed && !strokes.length && paths.length ? {paths} : {}),
	};
}

export const NOT_CONFIRMED = 'Not confirmed';

export function buildSignatureSVG(input) {
	const box = normalizeSignatureBox(input);
	if (!box) throw new TypeError('Invalid signature box');
	const {width, height, label, signed, date, strokes, signer} = box;
	const baselineY = Math.max(16, height - 22);
	const captionY = height - 7;
	const title = label || (signed ? 'Signed signature' : 'Signature');
	const metaJson = JSON.stringify({
		v: 1,
		id: box.id,
		...(label ? {label} : {}),
		width,
		height,
		signed,
		...(box.unconfirmed ? {unconfirmed: true} : {}),
		...(signed && date ? {date} : {}),
		...(signed && signer ? {signer} : {}),
		...(signed && strokes.length ? {strokes} : {}),
		...(signed && box.paths?.length ? {paths: box.paths} : {}),
	});
	const darkStyle = '<style>@media (prefers-color-scheme:dark){[fill="#121212"]{fill:#fafafa}[stroke="#121212"]{stroke:#fafafa}[fill="#595959"]{fill:#b8b8b8}[stroke="#8c8c8c"]{stroke:#737373}}</style>';
	const line = '<line x1="12" y1="' + baselineY + '" x2="' + (width - 12) + '" y2="' + baselineY + '" stroke="#8c8c8c" stroke-width="' + (signed ? '0.75' : '1') + '"/>';
	let ink = '';
	if (signed) {
		const ds = strokes.length ? strokes.map(pts => signingPenPath(pts)).filter(Boolean) : (box.paths || []);
		if (ds.length) ink = '<g data-signature-ink="1">' + ds.map(d => '<path d="' + escapeXml(d) + '" fill="#121212"/>').join('') + '</g>';
	}
	const caption = [label, signed && signer, box.unconfirmed && NOT_CONFIRMED].filter(Boolean).join(' \u00b7 ');
	const labelEl = caption
		? '<text x="12" y="' + captionY + '" font-family="system-ui,sans-serif" font-size="11" fill="#595959">' + escapeXml(caption) + '</text>'
		: '';
	const dateEl = signed && date
		? '<text x="' + (width - 12) + '" y="' + captionY + '" text-anchor="end" font-family="ui-monospace,monospace" font-size="10" fill="#595959">' + escapeXml(date) + '</text>'
		: '';
	return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height + '" color="#121212" role="img">' +
		'<title>' + escapeXml(title) + '</title>' +
		'<metadata id="rapier-signature">' + escapeXml(metaJson) + '</metadata>' +
		darkStyle + line + ink + labelEl + dateEl + '</svg>';
}

export function readSignatureSVG(svgText) {
	if (typeof svgText !== 'string' || !svgText.includes('<metadata id="rapier-signature">')) return null;
	const match = /<metadata id="rapier-signature">([\s\S]*?)<\/metadata>/.exec(svgText);
	if (!match) return null;
	try {
		const data = JSON.parse(unescapeXml(match[1]));
		if (!data || typeof data !== 'object' || data.v !== 1) return null;
		return normalizeSignatureBox(data);
	} catch (_) {
		return null;
	}
}

export function isSignatureDataUrl(url, signedFilter = null) {
	const prefix = svgDataPrefix(url, 3200);
	if (!prefix.includes('<metadata id="rapier-signature">')) return false;
	if (signedFilter === null) return true;
	const parsed = readSignatureSVG(prefix + '</metadata></svg>');
	if (parsed) return parsed.signed === signedFilter;
	const flag = /&quot;signed&quot;:(true|false)|"signed":(true|false)/.exec(prefix);
	if (flag) return ((flag[1] || flag[2]) === 'true') === signedFilter;
	return signedFilter === true;
}

export function normalizeSignatureFence(block, prior = null) {
	if (!block || block.kind !== 'rapier-signature') return null;
	const attrs = block.attrs || {};
	let body = {};
	if (typeof block.body === 'string' && block.body.trim()) {
		try { body = JSON.parse(block.body); } catch (_) { return null; }
		if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	}
	const id = attrs.id || (typeof body.id === 'string' ? body.id.trim() : '');
	if (!id || !ID_RE.test(id)) return null;
	const label = typeof body.label === 'string' ? body.label
		: typeof attrs.label === 'string' ? attrs.label
		: typeof attrs.alt === 'string' ? attrs.alt
		: (prior?.label ?? '');
	const width = body.width ?? attrs.width ?? prior?.width ?? DEFAULT_SIGNATURE_WIDTH;
	const height = body.height ?? attrs.height ?? prior?.height ?? DEFAULT_SIGNATURE_HEIGHT;
	const explicitClear = body.signed === false || attrs.signed === 'false' || body.clear === true;
	const hasNewStrokes = Array.isArray(body.strokes) && body.strokes.length > 0;
	const keepPriorSigned = !explicitClear && !hasNewStrokes && prior?.signed === true;
	const strokes = explicitClear ? [] : hasNewStrokes ? body.strokes : keepPriorSigned ? prior.strokes : [];
	const paths = explicitClear ? [] : Array.isArray(body.paths) ? body.paths : keepPriorSigned ? (prior.paths || []) : [];
	const attrDate = typeof attrs.signed === 'string' && DATE_RE.test(attrs.signed) ? attrs.signed : '';
	const date = explicitClear ? '' : (typeof body.date === 'string' && DATE_RE.test(body.date) ? body.date : attrDate || (keepPriorSigned ? prior.date : ''));
	const signed = explicitClear ? false : Boolean(body.signed === true || attrDate || strokes.length || paths.length || keepPriorSigned);
	const signer = explicitClear ? '' : typeof body.signer === 'string' ? body.signer : keepPriorSigned ? prior.signer : '';
	return normalizeSignatureBox({id, label, width, height, signed, date, signer, strokes, paths});
}

export function claimsSignature(block) {
	const attrs = block?.attrs || {};
	let body = {};
	try { body = JSON.parse(block.body) || {}; } catch (_) {}
	return [body.signed, attrs.signed].some(value => value !== undefined && value !== null && value !== false && value !== '' && value !== 'false') ||
		[body.date, body.signer, body.strokes, body.paths, attrs.date, attrs.signer].some(value => value?.length > 0);
}

export function normalizeSignatureLayout(layout) {
	if (!layout) return '';
	if (typeof layout === 'string') {
		const trimmed = layout.trim();
		if (!trimmed) return '';
		const parsed = parseLayout(trimmed);
		return parsed && validLayout(parsed) ? formatLayout(parsed) : '';
	}
	if (typeof layout === 'object' && !Array.isArray(layout)) {
		const clean = {};
		if (typeof layout.width === 'number' && layout.width > 0 && layout.width <= 100) clean.width = Math.round(layout.width * 100) / 100;
		if (typeof layout.wrap === 'string' && ['around', 'beside', 'box', 'behind', 'front'].includes(layout.wrap)) clean.wrap = layout.wrap;
		if (typeof layout.x === 'number' && layout.x >= 0 && layout.x <= 100) {
			if (!clean.width && !clean.wrap) clean.width = 50;
			clean.x = Math.round(layout.x * 100) / 100;
		}
		if (typeof layout.y === 'number' && Number.isFinite(layout.y) && layout.y >= -50) {
			if (!clean.wrap) clean.wrap = 'front';
			clean.y = Math.round(layout.y * 100) / 100;
		}
		if (!Object.hasOwn(clean, 'x') && !Object.hasOwn(clean, 'wrap') && typeof layout.align === 'string' && ['left', 'center', 'right'].includes(layout.align)) {
			clean.align = layout.align;
		}
		if (layout.lock === 'on' || layout.lock === true) clean.lock = 'on';
		return Object.keys(clean).length && validLayout(clean) ? formatLayout(clean) : '';
	}
	return '';
}

const PICTURE_LINE = /^ {0,3}\[([^\]\r\n]+)\]: ?(data:image\/\S+)[^\r\n]*/gm;
function pictureLines(text) {
	const blocks = [...text.matchAll(PICTURE_LINE)].map(row => ({id: normalizeLabel(row[1]), label: normalizeLabel(row[1]), url: row[2], start: row.index, end: row.index + row[0].length}));
	let appendixStart = text.length;
	for (const block of blocks.toReversed()) if (text.slice(block.end, appendixStart).trim()) break; else appendixStart = block.start;
	return {plain: true, blocks, assets: new Map(blocks.toReversed().map(block => [block.id, block])), appendixStart};
}
function documentAssets(text) {
	try { return parsedAssets(text); } catch (error) { if (error?.message !== 'markdown_parser_unavailable') throw error; return pictureLines(text); }
}

const IMAGE_OCC_RE = /!\[((?:\\.|[^\]\\])*)\]\[([^\]\r\n]+)\]/g;

export function findMarkdownSignatureBoxes(source) {
	const text = String(source || '');
	const assets = documentAssets(text);
	const found = [];
	const seenIds = new Set();

	IMAGE_OCC_RE.lastIndex = 0;
	for (let match; (match = IMAGE_OCC_RE.exec(text));) {
		const imageStart = match.index;
		const imageEnd = imageStart + match[0].length;
		if (imageStart >= assets.appendixStart) break;
		const ref = normalizeLabel(match[2]);
		const record = assets.assets.get(ref);
		if (!record || !/^data:image\/svg\+xml(?:;base64)?,/i.test(record.url)) continue;
		if (!isSignatureDataUrl(record.url)) continue;
		let svgText;
		try { svgText = decoder.decode(decodeDataImageBytes(record.url).bytes); } catch (_) { continue; }
		const box = readSignatureSVG(svgText);
		if (!box) continue;
		const marker = /<!-- rapier-block:([A-Za-z0-9_-]+) rapier-signature -->\r?\n\r?\n$/.exec(text.slice(0, imageStart));
		const start = marker ? imageStart - marker[0].length : imageStart;
		const placed = /^[ \t]*(<!--md-layout:v1[^>\r\n]*-->)/.exec(text.slice(imageEnd));
		const end = imageEnd + (placed ? placed[0].length : 0);
		const id = marker?.[1] || box.id;
		seenIds.add(id);
		found.push({
			id,
			kind: 'asset',
			start,
			end,
			imageStart,
			imageEnd,
			assetLabel: record.label,
			layout: placed ? placed[1] : '',
			layoutProps: placed ? (parseLayout(placed[1]) || {}) : {},
			box: {...box, id},
			svg: svgText,
		});
	}

	let fences = [];
	try { fences = fencedBlocks(text).filter(b => b.kind === 'rapier-signature'); } catch (_) {}
	for (const block of fences) {
		if (seenIds.has(block.id)) continue;
		const box = normalizeSignatureFence(block);
		if (!box) continue;
		seenIds.add(box.id);
		found.push({
			id: box.id,
			kind: 'fence',
			start: block.start,
			end: block.end,
			imageStart: block.start,
			imageEnd: block.end,
			assetLabel: null,
			layout: block.layout || '',
			layoutProps: block.layout ? (parseLayout(block.layout) || {}) : {},
			box,
		});
	}

	found.sort((a, b) => a.start - b.start);
	return found;
}

export function markdownHasEmptySignatureBox(source) {
	const text = String(source || '');
	if (/```rapier-signature\b[^\r\n]*\r?\n[\s\S]*?```/.test(text)) {
		if (findMarkdownSignatureBoxes(text).some(entry => !entry.box.signed)) return true;
	}
	if (!text.includes('data:image/svg+xml')) return false;
	return findMarkdownSignatureBoxes(text).some(entry => !entry.box.signed);
}

export function carriesSignature(source) {
	const raw = String(source || ''), text = /&(?:#|amp|lt|gt|quot|apos|nbsp)/.test(raw) ? raw + '\n' + unescapeXml(raw) : raw;
	if (!/rapier-signature|data:image\/svg\+xml/i.test(text)) return false;
	const boxes = part => [...part.matchAll(/<metadata id="rapier-signature">[\s\S]*?<\/metadata>/g)].map(([row]) => readSignatureSVG(row)).filter(Boolean);
	const signed = svg => { const held = boxes(svg); return held.some(box => box.signed) || held.length > 0 && /<(?:path|poly\w+|image|use|svg|foreignObject)\b|data-signature-ink/i.test(svg.slice(svg.indexOf('<svg') + 4)); };
	if (boxes(text).some(box => box.signed)) return true;
	for (const [svg] of text.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)) if (signed(svg)) return true;
	const urls = new Set();
	try { for (const asset of documentAssets(raw).assets.values()) urls.add(asset.url); } catch (_) {}
	for (const match of text.matchAll(/(["']?)(data:image\/svg\+xml(?:;base64,[\w+/=]*|,[^\s"'<>]*))/gi)) {
		const until = match[1] ? text.indexOf(match[1], match.index + 1) : -1;
		urls.add(until < 0 ? match[2] : text.slice(match.index + 1, until).replace(/\s+/g, ''));
	}
	for (const url of urls) {
		if (!svgDataPrefix(url, 3200).includes('<metadata id="rapier-signature">')) continue;
		try { if (signed(decoder.decode(decodeDataImageBytes(url).bytes))) return true; } catch (_) { return true; }
	}
	try { return fencedBlocks(raw).some(block => normalizeSignatureFence(block)?.signed === true); } catch (_) { return false; }
}

export async function withoutSignatures(source) {
	let text = String(source || '');
	for (const {id, box} of findMarkdownSignatureBoxes(text)) if (box.signed || box.strokes?.length || box.paths?.length)
		text = (await updateMarkdownSignatureBox(text, id, {signed: false, date: '', strokes: [], paths: []}))?.source ?? text;
	return carriesSignature(text) ? null : text;
}

export async function addMarkdownSignatureBox(source, spec = {}, {atOffset = null} = {}) {
	const text = String(source || '');
	const existing = findMarkdownSignatureBoxes(text);
	const used = new Set(existing.map(b => b.id));
	let id = spec.id && ID_RE.test(spec.id) ? spec.id : '';
	if (!id || used.has(id)) {
		let n = existing.length + 1;
		while (used.has('sig-' + n)) n++;
		id = 'sig-' + n;
	}
	const box = normalizeSignatureBox({...spec, id});
	const layout = normalizeSignatureLayout(spec.layout);
	const svg = buildSignatureSVG(box);
	const asset = await createAsset(encoder.encode(svg), null, {
		codec: 'image/svg+xml',
		title: box.label || 'Signature ' + id,
	});
	const assets = documentAssets(text);
	const insertAt = atOffset == null ? assets.appendixStart : Math.max(0, Math.min(assets.appendixStart, atOffset));
	const before = text.slice(0, insertAt), after = text.slice(insertAt);
	const lead = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
	const trail = !after ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
	const caption = box.label || 'Signature';
	const occurrence = '<!-- rapier-block:' + id + ' rapier-signature -->\n\n![' + escapeImageAlt(caption) + '][' + asset.label + ']' + (layout ? ' ' + layout : '');
	const combined = before + lead + occurrence + trail + after;
	const appended = appendAssetText(combined, asset);
	return {source: appended.source, id, box, layout};
}

function dropUnusedDefinition(text, assetLabel) {
	if (!assetLabel) return text;
	const norm = normalizeLabel(assetLabel);
	const assets = documentAssets(text);
	let nonDef = '', at = 0;
	for (const row of assets.blocks) { nonDef += text.slice(at, row.start); at = row.end; }
	nonDef += text.slice(at);
	if (assets.plain ? [...nonDef.matchAll(IMAGE_OCC_RE)].some(row => normalizeLabel(row[2]) === norm) : referenceOccurs(nonDef, norm)) return text;
	const block = assets.blocks.find(b => b.id === norm);
	if (!block) return text;
	let from = block.start, to = block.end;
	while (from > 0 && (text[from - 1] === '\n' || text[from - 1] === '\r')) from--;
	if (from > 0) from += (text[from] === '\r' && text[from + 1] === '\n' ? 2 : 1);
	if (to < text.length && text[to] === '\r') to++;
	if (to < text.length && text[to] === '\n') to++;
	return text.slice(0, from) + text.slice(to);
}

export async function updateMarkdownSignatureBox(source, id, patch = {}) {
	const text = String(source || '');
	const entries = findMarkdownSignatureBoxes(text);
	const target = entries.find(row => row.id === id);
	if (!target) return null;
	const ink = box => JSON.stringify([box?.strokes || [], box?.paths || []]);
	const nextBox = normalizeSignatureBox({
		...target.box,
		...(patch.label !== undefined ? {label: patch.label} : {}),
		...(patch.width !== undefined ? {width: patch.width} : {}),
		...(patch.height !== undefined ? {height: patch.height} : {}),
		...(patch.strokes !== undefined ? {strokes: patch.strokes} : {}),
		...(patch.paths !== undefined ? {paths: patch.paths} : {}),
		...(patch.signed !== undefined ? {signed: patch.signed} : {}),
		...(patch.unconfirmed === true ? {unconfirmed: true} : {}),
		...(patch.date !== undefined ? {date: patch.date} : {}),
		...(patch.signer !== undefined ? {signer: patch.signer} : patch.strokes !== undefined && JSON.stringify(normalizeSignatureStrokes(patch.strokes)) !== JSON.stringify(target.box.strokes) ? {signer: ''} : {}),
	});
	if (patch.unconfirmed !== true && ink(nextBox) !== ink(target.box)) delete nextBox.unconfirmed;
	const nextLayout = patch.layout !== undefined ? normalizeSignatureLayout(patch.layout) : target.layout;
	const svg = buildSignatureSVG(nextBox);
	const asset = await createAsset(encoder.encode(svg), null, {
		codec: 'image/svg+xml',
		title: nextBox.label || 'Signature ' + id,
	});
	const caption = nextBox.label || 'Signature';
	const marker = '<!-- rapier-block:' + id + ' rapier-signature -->\n\n';
	const trailingNewline = target.kind === 'fence' && /\r?\n$/.test(text.slice(target.start, target.end)) ? '\n' : '';
	const replacement = marker + '![' + escapeImageAlt(caption) + '][' + asset.label + ']' + (nextLayout ? ' ' + nextLayout : '') + trailingNewline;
	const replaced = text.slice(0, target.start) + replacement + text.slice(target.end);
	const retired = target.assetLabel && target.assetLabel !== asset.label ? dropUnusedDefinition(replaced, target.assetLabel) : replaced;
	const appended = appendAssetText(retired, asset);
	return {source: appended.source, id, box: nextBox, layout: nextLayout};
}

export function removeMarkdownSignatureBox(source, id) {
	const text = String(source || '');
	const entries = findMarkdownSignatureBoxes(text);
	const target = entries.find(row => row.id === id);
	if (!target) return null;
	let from = target.start, to = target.end;
	if (to < text.length && text[to] === '\r') to++;
	if (to < text.length && text[to] === '\n') to++;
	if (from > 0 && text[from - 1] === '\n' && to < text.length && text[to] === '\n') to++;
	const next = text.slice(0, from) + text.slice(to);
	return {source: dropUnusedDefinition(next, target.assetLabel), removed: target};
}

export function putSignatureBoxBack(source, id, prior) {
	const target = findMarkdownSignatureBoxes(source).find(row => row.id === id), before = findMarkdownSignatureBoxes(prior).find(row => row.id === id);
	if (!target) return source;
	if (!before) return removeMarkdownSignatureBox(source, id).source;
	const end = before.kind === 'fence' && /\n$/.test(prior.slice(before.start, before.end)) && source[target.end] === '\n' ? target.end + 1 : target.end;
	const text = dropUnusedDefinition(source.slice(0, target.start) + prior.slice(before.start, before.end) + source.slice(end), target.assetLabel);
	const kept = before.assetLabel && !documentAssets(text).assets.has(normalizeLabel(before.assetLabel)) && documentAssets(prior).blocks.find(row => row.id === normalizeLabel(before.assetLabel));
	return kept ? text.trimEnd() + '\n\n' + prior.slice(kept.start, kept.end).trim() + '\n' : text;
}

export function wordsBesideSignatures(source) {
	let text = String(source || '');
	const found = findMarkdownSignatureBoxes(text), first = new Map(found.toReversed().map(row => [row.id, row]));
	for (const row of found.toReversed()) {
		const words = row.svg && row.svg !== buildSignatureSVG(row.box) ? ' ' + row.svg.replace(/\s+/g, ' ') : '';
		text = text.slice(0, row.start) + (words || first.get(row.id) === row ? '\n\n[' + row.id + ' ' + row.box.label + words + ']\n\n' : '\n\n') + text.slice(row.end);
	}
	return found.reduce((words, row) => dropUnusedDefinition(words, row.assetLabel), text);
}

export function formatSignatureFence(box, layout = '') {
	const norm = normalizeSignatureBox(box);
	const attrs = {
		id: norm.id,
		...(norm.label ? {label: norm.label} : {}),
		...(norm.signed && norm.date ? {signed: norm.date} : {}),
	};
	const body = norm.signed
		? {signed: true, ...(norm.unconfirmed ? {unconfirmed: true} : {}), ...(norm.date ? {date: norm.date} : {}), width: norm.width, height: norm.height, strokes: norm.strokes.length}
		: {signed: false, width: norm.width, height: norm.height};
	const cleanLayout = normalizeSignatureLayout(layout);
	return blockText('rapier-signature', attrs, JSON.stringify(body, null, 2)) + (cleanLayout ? '\n' + cleanLayout : '');
}
