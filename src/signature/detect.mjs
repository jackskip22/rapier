// SPDX-License-Identifier: AGPL-3.0-only
import {documentAssets} from '../images/assets.mjs';
import {
	DEFAULT_SIGNATURE_WIDTH,
	DEFAULT_SIGNATURE_HEIGHT,
	findMarkdownSignatureBoxes,
	buildSignatureSVG,
} from './box.mjs';
import {createAsset, appendAssetText, escapeImageAlt} from '../images/assets.mjs';

const encoder = new TextEncoder();

const LABEL_KEYWORD_RE = /\b(?:signatures?|sign\s+here|signed(?:\s+by)?|authorized\s+sign(?:er|atory))\b/i;
const SHORT_LABEL_LINE_RE = /^(?:[-*+]\s+|\d+[.)]\s+|>\s*)?\*{0,2}\s*([^|\r\n]{0,56}?\b(?:signatures?|sign\s+here|signed(?:\s+by)?|authorized\s+sign(?:er|atory))\b[^|\r\n]{0,28}?)\s*\*{0,2}\s*:?\s*$/i;
const INLINE_UNDERSCORE_RE = /^(?:[-*+]\s+|\d+[.)]\s+|>\s*)?\*{0,2}\s*([^|\r\n]{0,56}?\b(?:signatures?|sign\s+here|signed(?:\s+by)?|authorized\s+sign(?:er|atory))\b[^|\r\n:]{0,20}?)\s*\*{0,2}\s*:?[ \t]+(?:X[ \t]*)?(_{3,})[ \t]*$/i;
const SAYS_WHO_RE = /^\s*signed\s+by\s+(?!(?:the\s+|an?\s+)?(?:client|buyer|seller|tenant|landlord|lessee|lessor|witness|authori[sz]ed|customer|employee|employer|party|parties|advisor|provider|contractor|borrower|lender|owner|agent|guarantor|x)\b)[^:_]*[^:_\s][^_]*$/i;
export const saysWhoSigned = text => SAYS_WHO_RE.test(text) && !/:\s*$/.test(text);
const BARE_X_LINE_RE = /^[ \t]*(?:X[ \t]+|_{5,})[ \t]*$/;
const UNDERSCORE_ONLY_RE = /^[ \t]*(?:X[ \t]*)?_{3,}[ \t]*$/;

function cleanLabel(raw) {
	return String(raw || '')
		.replace(/^.*_{3,}/s, '')
		.replace(/[*_`~]+/g, '')
		.replace(/:+\s*$/, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120) || 'Signature';
}

function parseTableCells(line) {
	const trimmed = line.trim();
	if (!trimmed.includes('|')) return null;
	const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
	const cells = [];
	let cur = '', startOffset = line.indexOf('|') === 0 ? line.indexOf('|') + 1 : line.indexOf(trimmed);
	let pos = line.indexOf(trimmed);
	if (line[pos] === '|') pos++;
	let cellStart = pos;
	for (let i = pos; i < line.length; i++) {
		if (line[i] === '\\' && line[i + 1] === '|') { cur += '|'; i++; continue; }
		if (line[i] === '|') {
			cells.push({text: cur.trim(), raw: cur, start: cellStart, end: i});
			cur = '';
			cellStart = i + 1;
		} else {
			cur += line[i];
		}
	}
	const trailTrimmed = cur.trim();
	if (trailTrimmed || !trimmed.endsWith('|')) {
		cells.push({text: trailTrimmed, raw: cur, start: cellStart, end: line.length});
	}
	return cells.length ? cells : null;
}

function isTableSeparator(cells) {
	return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c.text));
}

function isSignableCellText(text) {
	return !text || UNDERSCORE_ONLY_RE.test(text) || /^sign\s+here$/i.test(text);
}

export function detectMarkdownSignatures(source) {
	const text = String(source || '');
	const appendixStart = documentAssets(text).appendixStart;
	const body = text.slice(0, appendixStart);
	const existing = findMarkdownSignatureBoxes(text);
	const overlapsExisting = (a, b) => existing.some(box => Math.max(a, box.start - 4) <= Math.min(b, box.end + 4));

	const lines = [];
	let offset = 0;
	for (const rawLine of body.split(/\n/)) {
		const content = (rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine).replace(/\\_/g, '__');
		const eolLen = rawLine.endsWith('\r') ? 2 : 1;
		const end = Math.min(body.length, offset + content.length);
		lines.push({index: lines.length, text: content, start: offset, end, nextLineStart: Math.min(body.length, offset + content.length + eolLen)});
		offset += rawLine.length + 1;
	}

	const detected = [];
	let fence = null;
	let inHtmlComment = false;
	let nextAutoId = 1;
	const usedIds = new Set(existing.map(b => b.id));
	const allocId = () => {
		while (usedIds.has('detected-sig-' + nextAutoId)) nextAutoId++;
		const id = 'detected-sig-' + nextAutoId++;
		usedIds.add(id);
		return id;
	};

	for (let i = 0; i < lines.length; i++) {
		const row = lines[i];
		const trimmed = row.text.trim();

		const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(row.text);
		if (fence) {
			if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null;
			continue;
		}
		if (fenceMatch) { fence = fenceMatch[1]; continue; }

		if (inHtmlComment) {
			if (trimmed.includes('-->')) inHtmlComment = false;
			continue;
		}
		if (trimmed.startsWith('<!--')) {
			if (!trimmed.includes('-->')) inHtmlComment = true;
			continue;
		}

		if (trimmed.startsWith('|') || (trimmed.includes('|') && i + 1 < lines.length && lines[i + 1].text.includes('|'))) {
			const tableRows = [];
			let t = i;
			while (t < lines.length) {
				const cells = parseTableCells(lines[t].text);
				if (!cells || cells.length < 2 && !lines[t].text.trim().startsWith('|')) break;
				tableRows.push({line: lines[t], cells});
				t++;
			}
			if (tableRows.length >= 2 && isTableSeparator(tableRows[1].cells)) {
				const headers = tableRows[0].cells;
				const sigCols = [];
				headers.forEach((cell, colIdx) => {
					const plain = cell.text.replace(/[*_`~]/g, '').trim();
					if ( plain.length <= 40 && LABEL_KEYWORD_RE.test(plain) ) {
						sigCols.push({colIdx, headerLabel: cleanLabel(plain)});
					}
				});
				for (let r = 2; r < tableRows.length; r++) {
					const dataRow = tableRows[r];
					for (const {colIdx, headerLabel} of sigCols) {
						const cell = dataRow.cells[colIdx];
						if (!cell || !isSignableCellText(cell.text)) continue;
						const cellAbsStart = dataRow.line.start + cell.start;
						const cellAbsEnd = dataRow.line.start + cell.end;
						if (overlapsExisting(cellAbsStart, cellAbsEnd)) continue;
						const firstCol = colIdx !== 0 ? dataRow.cells[0]?.text.replace(/[*_`~:]/g, '').trim() : '';
						const label = firstCol && !LABEL_KEYWORD_RE.test(firstCol) && firstCol.length <= 40
							? `${firstCol} — ${headerLabel}`
							: headerLabel;
						detected.push({
							id: allocId(),
							kind: 'table-cell',
							label,
							line: dataRow.line.index + 1,
							start: cellAbsStart,
							end: cellAbsEnd,
							replaceStart: cellAbsStart,
							replaceEnd: cellAbsEnd,
							width: DEFAULT_SIGNATURE_WIDTH,
							height: DEFAULT_SIGNATURE_HEIGHT,
						});
					}
					for (let c = 0; c < dataRow.cells.length - 1; c++) {
						const leftText = dataRow.cells[c].text.replace(/[*_`~]/g, '').trim();
						const rightCell = dataRow.cells[c + 1];
						if (!leftText || leftText.length > 48 || !LABEL_KEYWORD_RE.test(leftText)) continue;
						if (!isSignableCellText(rightCell.text)) continue;
						if (sigCols.some(sc => sc.colIdx === c + 1)) continue;
						const cellAbsStart = dataRow.line.start + rightCell.start;
						const cellAbsEnd = dataRow.line.start + rightCell.end;
						if (overlapsExisting(cellAbsStart, cellAbsEnd)) continue;
						detected.push({
							id: allocId(),
							kind: 'table-cell',
							label: cleanLabel(leftText),
							line: dataRow.line.index + 1,
							start: cellAbsStart,
							end: cellAbsEnd,
							replaceStart: cellAbsStart,
							replaceEnd: cellAbsEnd,
							width: DEFAULT_SIGNATURE_WIDTH,
							height: DEFAULT_SIGNATURE_HEIGHT,
						});
					}
				}
				i = t - 1;
				continue;
			}
		}

		const inlineMatch = INLINE_UNDERSCORE_RE.exec(row.text);
		if (inlineMatch && !overlapsExisting(row.start, row.end)) {
			const underIdx = row.text.lastIndexOf(inlineMatch[2]);
			detected.push({
				id: allocId(),
				kind: 'inline-line',
				label: cleanLabel(inlineMatch[1]),
				line: row.index + 1,
				start: row.start,
				end: row.end,
				replaceStart: row.start + underIdx,
				replaceEnd: row.end,
				keepLabelPrefix: row.text.slice(0, underIdx).trimEnd(),
				width: DEFAULT_SIGNATURE_WIDTH,
				height: DEFAULT_SIGNATURE_HEIGHT,
			});
			continue;
		}

		const labelMatch = SHORT_LABEL_LINE_RE.exec(row.text);
		if (labelMatch && !saysWhoSigned(row.text)) {
			const rawLabel = labelMatch[1].trim();
			const hasColon = /:\s*\*?\*?\s*$/.test(row.text);
			const exactCue = /^(?:(?:client|buyer|seller|tenant|landlord|witness|authori[sz]ed|customer|employee|employer|party\s+[ab12]|advisor|provider|contractor)\s+)?(?:signature|sign\s+here|signed(?:\s+by)?)$/i.test(rawLabel.replace(/[*_`~]/g, '').trim());
			if (!hasColon && !exactCue) continue;
			if (/^#{1,6}\s/.test(trimmed)) continue;

			const next1 = lines[i + 1];
			const next2 = lines[i + 2];
			if (next1 && UNDERSCORE_ONLY_RE.test(next1.text)) {
				if (!overlapsExisting(row.start, next1.end)) {
					detected.push({
						id: allocId(),
						kind: 'label-underscore',
						label: cleanLabel(rawLabel),
						line: row.index + 1,
						start: row.start,
						end: next1.end,
						replaceStart: next1.start,
						replaceEnd: next1.end,
						width: DEFAULT_SIGNATURE_WIDTH,
						height: DEFAULT_SIGNATURE_HEIGHT,
					});
				}
				i += 1;
				continue;
			}
			if (next1 && !next1.text.trim() && next2 && UNDERSCORE_ONLY_RE.test(next2.text)) {
				if (!overlapsExisting(row.start, next2.end)) {
					detected.push({
						id: allocId(),
						kind: 'label-underscore',
						label: cleanLabel(rawLabel),
						line: row.index + 1,
						start: row.start,
						end: next2.end,
						replaceStart: next2.start,
						replaceEnd: next2.end,
						width: DEFAULT_SIGNATURE_WIDTH,
						height: DEFAULT_SIGNATURE_HEIGHT,
					});
				}
				i += 2;
				continue;
			}
			if (!next1 || !next1.text.trim()) {
				const afterBlank = next1 ? next1.end : row.end;
				if (!overlapsExisting(row.start, afterBlank + 4)) {
					detected.push({
						id: allocId(),
						kind: 'label-blank',
						label: cleanLabel(rawLabel),
						line: row.index + 1,
						start: row.start,
						end: afterBlank,
						replaceStart: row.end,
						replaceEnd: row.end,
						width: DEFAULT_SIGNATURE_WIDTH,
						height: DEFAULT_SIGNATURE_HEIGHT,
					});
				}
				continue;
			}
		}

		if (BARE_X_LINE_RE.test(row.text) && lines[i + 1]) {
			const below = SHORT_LABEL_LINE_RE.exec(lines[i + 1].text);
			if (below && !overlapsExisting(row.start, lines[i + 1].end)) {
				detected.push({
					id: allocId(),
					kind: 'underscore-above-label',
					label: cleanLabel(below[1]),
					line: row.index + 1,
					start: row.start,
					end: lines[i + 1].end,
					replaceStart: row.start,
					replaceEnd: row.end,
					width: DEFAULT_SIGNATURE_WIDTH,
					height: DEFAULT_SIGNATURE_HEIGHT,
				});
				i += 1;
			}
		}
	}

	return detected;
}

export async function applyDetectedMarkdownBoxes(source, items) {
	let text = String(source || '');
	const assetsToAppend = [];
	const sorted = [...items].sort((a, b) => b.replaceStart - a.replaceStart);
	for (const item of sorted) {
		const svg = buildSignatureSVG({
			id: item.id,
			label: item.label,
			width: item.width || DEFAULT_SIGNATURE_WIDTH,
			height: item.height || DEFAULT_SIGNATURE_HEIGHT,
			signed: Boolean(item.signed),
			date: item.date || '',
			signer: item.signer || '',
			strokes: item.strokes || [],
		});
		const asset = await createAsset(encoder.encode(svg), null, {
			codec: 'image/svg+xml',
			title: item.label || 'Signature ' + item.id,
		});
		assetsToAppend.push(asset);
		const caption = escapeImageAlt(item.label || 'Signature');
		const layoutSuffix = item.layout ? ' ' + item.layout : '';
		let replacement;
		if (item.kind === 'table-cell') {
			replacement = ' ![' + caption + '][' + asset.label + '] ';
		} else if (item.kind === 'inline-line') {
			replacement = '\n\n<!-- rapier-block:' + item.id + ' rapier-signature -->\n\n![' + caption + '][' + asset.label + ']' + layoutSuffix;
		} else if (item.kind === 'label-blank') {
			replacement = '\n\n<!-- rapier-block:' + item.id + ' rapier-signature -->\n\n![' + caption + '][' + asset.label + ']' + layoutSuffix;
		} else {
			replacement = '\n<!-- rapier-block:' + item.id + ' rapier-signature -->\n\n![' + caption + '][' + asset.label + ']' + layoutSuffix + '\n';
		}
		text = text.slice(0, item.replaceStart) + replacement + text.slice(item.replaceEnd);
	}
	for (const asset of assetsToAppend.reverse()) {
		text = appendAssetText(text, asset).source;
	}
	return text;
}


const mulMatrix = (a, b) => [
	a[0] * b[0] + a[2] * b[1],
	a[1] * b[0] + a[3] * b[1],
	a[0] * b[2] + a[2] * b[3],
	a[1] * b[2] + a[3] * b[3],
	a[0] * b[4] + a[2] * b[5] + a[4],
	a[1] * b[4] + a[3] * b[5] + a[5],
];

const applyPt = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function transformBox(m, x1, y1, x2, y2) {
	const pts = [applyPt(m, x1, y1), applyPt(m, x1, y2), applyPt(m, x2, y1), applyPt(m, x2, y2)];
	const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
	const minX = Math.min(...xs), minY = Math.min(...ys);
	return {x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY};
}

export async function extractPdfPagePrimitives(page, opsEnum) {
	const viewport = page.getViewport({scale: 1});
	const [textContent, annotations, operatorList] = await Promise.all([
		page.getTextContent(),
		typeof page.getAnnotations === 'function' ? page.getAnnotations().catch(() => []) : Promise.resolve([]),
		page.getOperatorList(),
	]);

	const rawRuns = [];
	for (const item of textContent?.items || []) {
		if (!item || typeof item.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform)) continue;
		const tm = mulMatrix(viewport.transform, item.transform);
		const fontSize = Math.max(6, Math.hypot(tm[2], tm[3]) || Math.hypot(tm[0], tm[1]) || Number(item.height) || 12);
		const x = tm[4];
		const baselineY = tm[5];
		const width = Math.max(2, Number(item.width) || item.str.length * fontSize * 0.5);
		const height = Math.max(6, Number(item.height) || fontSize);
		rawRuns.push({
			str: item.str,
			x,
			y: baselineY - height * 0.82,
			baselineY,
			width,
			height,
			fontSize,
		});
	}
	rawRuns.sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);
	const textLines = [];
	for (const run of rawRuns) {
		const band = textLines.find(line =>
			Math.abs(line.baselineY - run.baselineY) <= Math.max(line.fontSize, run.fontSize) * 0.45 &&
			run.x <= line.x + line.width + Math.max(line.fontSize, run.fontSize) * 4 &&
			run.x + run.width >= line.x - Math.max(line.fontSize, run.fontSize) * 4
		);
		if (!band) {
			textLines.push({runs: [run], x: run.x, y: run.y, width: run.width, height: run.height, baselineY: run.baselineY, fontSize: run.fontSize});
		} else {
			band.runs.push(run);
			const right = Math.max(band.x + band.width, run.x + run.width);
			const bottom = Math.max(band.y + band.height, run.y + run.height);
			band.x = Math.min(band.x, run.x);
			band.y = Math.min(band.y, run.y);
			band.width = right - band.x;
			band.height = bottom - band.y;
		}
	}
	for (const line of textLines) {
		line.runs.sort((a, b) => a.x - b.x);
		let s = '';
		for (let i = 0; i < line.runs.length; i++) {
			if (i > 0) {
				const prev = line.runs[i - 1];
				const gap = line.runs[i].x - (prev.x + prev.width);
				if (gap > line.fontSize * 0.15 && !s.endsWith(' ') && !line.runs[i].str.startsWith(' ')) s += ' ';
			}
			s += line.runs[i].str;
		}
		line.text = s.trim();
	}

	const OPS = opsEnum || {};
	const lines = [];
	const rects = [];
	const stack = [];
	let ctm = [1, 0, 0, 1, 0, 0];
	let curX = 0, curY = 0, subMinX = Infinity, subMinY = Infinity, subMaxX = -Infinity, subMaxY = -Infinity, hasSub = false;
	const resetSub = () => { subMinX = subMinY = Infinity; subMaxX = subMaxY = -Infinity; hasSub = false; };
	const includePt = (x, y) => {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		hasSub = true;
		if (x < subMinX) subMinX = x;
		if (y < subMinY) subMinY = y;
		if (x > subMaxX) subMaxX = x;
		if (y > subMaxY) subMaxY = y;
	};
	const recordBBox = (x1, y1, x2, y2) => {
		const m = mulMatrix(viewport.transform, ctm);
		const box = transformBox(m, x1, y1, x2, y2);
		if (!Number.isFinite(box.x) || !Number.isFinite(box.y)) return;
		if (box.width >= 48 && box.width <= viewport.width * 0.92 && box.height <= 3.5) {
			lines.push(box);
		} else if (box.width >= 55 && box.width <= viewport.width * 0.92 && box.height >= 16 && box.height <= 180) {
			rects.push(box);
		}
	};

	const signed = [], marks = [];
	const fnArray = operatorList?.fnArray || [];
	const argsArray = operatorList?.argsArray || [];
	for (let i = 0; i < fnArray.length; i++) {
		const op = fnArray[i], args = argsArray[i] || [];
		if (op === OPS.beginMarkedContent || op === OPS.beginMarkedContentProps) {
			marks.push(marks.at(-1) || (/^RapierSig-/.test(args[0]?.name ?? args[0]) ? [] : null));
			if (marks.at(-1) && marks.at(-1) !== marks.at(-2)) signed.push(marks.at(-1));
		} else if (op === OPS.endMarkedContent) marks.pop();
		else if (marks.at(-1) && (op === OPS.constructPath || op === OPS.rawFillPath)) {
			if (args[2] && Number.isFinite(args[2][0])) marks.at(-1).push(transformBox(mulMatrix(viewport.transform, ctm), args[2][0], args[2][1], args[2][2], args[2][3]));
		} else if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
			stack.push(ctm);
			if (op === OPS.paintFormXObjectBegin && Array.isArray(args[0])) ctm = mulMatrix(ctm, Array.from(args[0]));
		} else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
			ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
		} else if (op === OPS.transform) {
			const mat = ArrayBuffer.isView(args[0]) || Array.isArray(args[0]) ? Array.from(args[0]) : Array.from(args);
			if (mat.length >= 6) ctm = mulMatrix(ctm, mat.slice(0, 6));
		} else if (op === OPS.constructPath || op === OPS.rawFillPath) {
			const mm = args[2];
			if (mm && typeof mm === 'object' && Number.isFinite(mm[0]) && Number.isFinite(mm[2])) {
				const buf = Array.isArray(args[1]) && (ArrayBuffer.isView(args[1][0]) || typeof args[1][0] === 'object') ? args[1][0] : null;
				const len = buf?.length ?? Object.keys(buf || {}).length;
				if (buf && len >= 6 && typeof buf[0] === 'number' && buf[0] <= 4) {
					let at = 0, sx1 = Infinity, sy1 = Infinity, sx2 = -Infinity, sy2 = -Infinity, count = 0;
					const flush = () => { if (count >= 2) recordBBox(sx1, sy1, sx2, sy2); sx1 = sy1 = Infinity; sx2 = sy2 = -Infinity; count = 0; };
					while (at < len) {
						const dop = buf[at++];
						if (dop === 0) {
							if (count >= 2 && sy2 - sy1 <= 2) flush();
							const px = buf[at++], py = buf[at++];
							sx1 = Math.min(sx1, px); sy1 = Math.min(sy1, py); sx2 = Math.max(sx2, px); sy2 = Math.max(sy2, py); count++;
						} else if (dop === 1) {
							const px = buf[at++], py = buf[at++];
							sx1 = Math.min(sx1, px); sy1 = Math.min(sy1, py); sx2 = Math.max(sx2, px); sy2 = Math.max(sy2, py); count++;
						} else if (dop === 2) {
							for (let k = 0; k < 3; k++) { const px = buf[at++], py = buf[at++]; sx1 = Math.min(sx1, px); sy1 = Math.min(sy1, py); sx2 = Math.max(sx2, px); sy2 = Math.max(sy2, py); count++; }
						} else if (dop === 3) {
							for (let k = 0; k < 2; k++) { const px = buf[at++], py = buf[at++]; sx1 = Math.min(sx1, px); sy1 = Math.min(sy1, py); sx2 = Math.max(sx2, px); sy2 = Math.max(sy2, py); count++; }
						} else if (dop === 4) {
							flush();
						} else break;
					}
					flush();
				} else {
					recordBBox(mm[0], mm[1], mm[2], mm[3]);
				}
			} else if (Array.isArray(args[0]) && Array.isArray(args[1])) {
				const subOps = args[0], coords = args[1];
				let c = 0;
				resetSub();
				for (const sop of subOps) {
					if (sop === OPS.moveTo || sop === OPS.lineTo) { includePt(coords[c++], coords[c++]); }
					else if (sop === OPS.rectangle) {
						const rx = coords[c++], ry = coords[c++], rw = coords[c++], rh = coords[c++];
						recordBBox(rx, ry, rx + rw, ry + rh);
					}
				}
				if (hasSub) recordBBox(subMinX, subMinY, subMaxX, subMaxY);
			}
		} else if (op === OPS.rectangle && args.length >= 4) {
			recordBBox(args[0], args[1], args[0] + args[2], args[1] + args[3]);
		} else if (op === OPS.moveTo) {
			resetSub(); curX = args[0]; curY = args[1]; includePt(curX, curY);
		} else if (op === OPS.lineTo) {
			curX = args[0]; curY = args[1]; includePt(curX, curY);
		} else if (op === OPS.stroke || op === OPS.closeStroke || op === OPS.fill || op === OPS.fillStroke) {
			if (hasSub) { recordBBox(subMinX, subMinY, subMaxX, subMaxY); resetSub(); }
		}
	}

	const sigWidgets = [];
	const textFields = [];
	for (const ann of annotations || []) {
		if (!Array.isArray(ann?.rect) || ann.rect.length !== 4) continue;
		const fieldName = String(ann.fieldName || '');
		const isSigField = ann.fieldType === 'Sig' ||
			(ann.fieldType !== 'Tx' && /sig/i.test(fieldName)) ||
			(ann.fieldType === 'Tx' && /\bsig(?:nature)?\b/i.test(fieldName) && !/(?:name|date|title|email|print)/i.test(fieldName));
		if (isSigField) {
			sigWidgets.push({
				...transformBox(viewport.transform, ann.rect[0], ann.rect[1], ann.rect[2], ann.rect[3]),
				label: cleanLabel(ann.alternativeText || fieldName || 'Signature'),
			});
			continue;
		}
		if (ann.fieldType === 'Tx' && !ann.readOnly) {
			const box = transformBox(viewport.transform, ann.rect[0], ann.rect[1], ann.rect[2], ann.rect[3]);
			if (box.width >= 12 && box.height >= 8) {
				const annotRefMatch = /^(\d+)R$/.exec(String(ann.id || ''));
				const rawVal = typeof ann.fieldValue === 'string'
					? ann.fieldValue
					: (Array.isArray(ann.fieldValue) ? ann.fieldValue.join(', ') : '');
				const daSize = Number(ann.defaultAppearanceData?.fontSize);
				const fontSize = Number.isFinite(daSize) && daSize > 0
					? Math.max(7, Math.min(36, Math.round(daSize * 10) / 10))
					: Math.max(8, Math.min(13, Math.round(box.height * 0.58 * 10) / 10));
				textFields.push({
					...box,
					annotObjNum: annotRefMatch ? Number(annotRefMatch[1]) : null,
					fieldName,
					label: cleanLabel(ann.alternativeText || fieldName || 'Text field'),
					value: rawVal,
					multiline: Boolean(ann.multiLine),
					maxLen: Number.isFinite(ann.maxLen) && ann.maxLen > 0 ? ann.maxLen : null,
					fontSize,
				});
			}
		}
	}

	return {
		width: viewport.width,
		height: viewport.height,
		textLines,
		lines,
		rects,
		sigWidgets,
		textFields,
		signed: signed.filter(ink => ink.length).map(ink => { const x = Math.min(...ink.map(item => item.x)), y = Math.min(...ink.map(item => item.y));
			return {x, y, width: Math.max(...ink.map(item => item.x + item.width)) - x, height: Math.max(...ink.map(item => item.y + item.height)) - y}; }),
	};
}

export function detectPdfPageTextFields(primitives, pageIndex = 0, startIndex = 1) {
	const {width: pageW, height: pageH, textFields = []} = primitives || {};
	const fields = [];
	let seq = startIndex;
	for (const tf of textFields) {
		const x = Math.max(0, Math.min(pageW - 12, Math.round(tf.x * 10) / 10));
		const y = Math.max(0, Math.min(pageH - 8, Math.round(tf.y * 10) / 10));
		const width = Math.max(12, Math.min(pageW - x, Math.round(tf.width * 10) / 10));
		const height = Math.max(10, Math.min(pageH - y, Math.round(tf.height * 10) / 10));
		fields.push({
			id: `pdf-field-${pageIndex + 1}-${seq++}`,
			pageIndex,
			x,
			y,
			width,
			height,
			annotObjNum: tf.annotObjNum ?? null,
			fieldName: tf.fieldName || '',
			label: tf.label || 'Text field',
			value: tf.value || '',
			multiline: Boolean(tf.multiline),
			maxLen: tf.maxLen ?? null,
			fontSize: tf.fontSize || 11,
		});
	}
	return fields;
}

const BLANK = /_{3}|\.{5}/;
const hasLabel = (line, textLines) => textLines.some(({runs}) => runs.some(run => run.x + run.width < line.x + 8 && line.y - run.baselineY > -2 && line.y - run.baselineY < 5));
export const printedMarks = primitives => [...(primitives?.textLines || []).flatMap(line => line.runs.map(run => ({...run, blank: BLANK.test(line.text)}))),
	...(primitives?.lines || []).map(line => ({...line, rule: true, blank: hasLabel(line, primitives.textLines)}))];

export function namePlaces(box, taken, pageHeight, pageWidth = 0) {
	const left = box.x + 2, right = left + Math.max(box.width, 180) - 4, bottom = box.y + box.height;
	const ink = taken.map(item => { const over = !item.str ? 0 : item.height * (/^[_.\s]+$/.test(item.str) ? 0.7 : 0.1); return {...item, y: item.y + over, height: item.height - over}; });
	const within = (from, to, x1, x2) => ink.filter(item => item.x < x2 && item.x + item.width > x1 && item.y < to && item.y + item.height > from);
	const inTheWay = (from, to) => within(from, to, left, right).filter(item => !item.rule);
	const others = item => !item.str || item.blank || BLANK.test(item.str), round = number => Math.round(number * 10) / 10;
	return [1, 2, 3].map(lines => {
		const tall = lines * 10, onTheirs = ink.some(item => item.rule && item.blank && item.x < right && item.x + item.width > left && item.y > bottom + 1 && item.y < bottom + 9 + tall);
		for (let offset = 1; !onTheirs && offset <= 44 && bottom + offset + tall < pageHeight - 4;) {
			const top = bottom + offset + 1, [item] = inTheWay(top, top + tall);
			if (offset > 1 && within(bottom + 1, top + tall, left, right).some(others)) break;
			if (!item) return round(offset);
			offset = item.y + item.height - bottom + 0.5;
		}
		const onLine = x => {
			const own = item => item.y + item.height > bottom - 6 && (item.rule || item.x < x && /^[^_.]*(_{3,}|\.{5,})\s*$/.test(item.str || ''));
			for (let rows = 1; rows <= lines * 2; rows++) {
				const room = Math.min(pageWidth - 24, ...within(bottom - 3 - rows * 10, bottom - 3, x, Infinity).filter(item => !own(item)).map(item => item.x - 6)) - x;
				if (rows * room >= lines * 190) return [round(x - box.x), round(Math.min(room, lines * 190))];
			}
			return null;
		};
		const beside = onLine(box.x + box.width + 6);
		if (beside) return beside;
		if (box.y - tall - 2 > 4 && !inTheWay(box.y - tall - 1, box.y).length && !within(box.y - tall - 12, bottom, left, right).some(item => others(item) && item.y + item.height < bottom - 6)) return -(box.height + tall + 2);
		const line = onLine(box.x);
		if (line) return line;
		if (!within(box.y - 12, box.y + tall, left, right).length) return -box.height;
		for (let up = tall + 5; up <= box.height; up += 1) if (!inTheWay(bottom - up + 1, bottom - up + 1 + tall).length) return -up;
		return -(tall + 5);
	});
}

const wordsOf = ({runs, text = '', x = 0, width = 0}) => (runs || [{str: text, x, width}]).flatMap(run => [...run.str.matchAll(/_+|[^\s_]+/g)].map(({0: word, index}) =>
	[word, run.x + run.width * index / run.str.length, run.x + run.width * (index + word.length) / run.str.length]));

export function roomForText(primitives, x, y) {
	const rows = primitives?.textLines || [], off = line => Math.abs(line.baselineY - line.fontSize * 0.3 - y);
	const near = Math.min(...rows.map(off)), here = near < 12 ? rows.filter(line => off(line) < near + 3) : [];
	const words = here.flatMap(wordsOf).sort((a, b) => a[1] - b[1]), blank = words.findIndex(([word, , to]) => word[0] === '_' && to > x + 4);
	const own = blank < 0 ? -1 : words.findLastIndex(([word], at) => at < blank && word[0] === '_') + 1, label = words.slice(own, blank);
	if (blank >= 0 && words[blank][1] > x && label.length && x > label[0][1] - 4 && !LABEL_KEYWORD_RE.test(label.map(([word]) => word).join(' '))) x = words[blank][1] + here[0].fontSize / 2;
	const beside = words.findLast(([word, , to]) => word[0] !== '_' && to <= x + 1);
	return {
		x, .../\bdat(?:e|um|a)\b|fecha|日付|날짜/i.test([...label, beside || ''].map(row => row[0]).join(' ')) && {date: true}, ...here.length && {foot: here[0].baselineY}, ...blank >= 0 && words[blank][1] + 2 < x && {from: words[blank][1] + 2}, next: Math.min(Infinity, ...words.map(([, from]) => from).filter(from => from > x + 8)),
		step: Math.min(Infinity, ...here.flatMap(line => rows.filter(row => !here.includes(row)).map(row => Math.abs(row.baselineY - line.baselineY)))),
	};
}

function clearOfOthers(box, ink) {
	let bottom = box.y + box.height, right = box.x + box.width, y = box.y;
	const line = box.under ? y : bottom - 8;
	for (const [from, , top, low] of ink) if (!box.under && low > line && low < bottom + 6 && from > box.x + 24 && from < right) right = from - 4;
	for (const [from, to, top, low] of ink) {
		if (to < box.x + 1 || from > right - 1) continue;
		if (low <= line) y = Math.max(y, low + 1);
		else if (box.under && top > line && top < bottom) bottom = top - 1;
	}
	return {...box, y, width: right - box.x, height: bottom - y};
}

const printedInk = (textLines, lines) => [...textLines.flatMap(line => wordsOf(line).map(([word, from, to]) => [from, /^[^:]{1,40}:$/.test(line.text || '') ? to + 220 : to, word[0] === '_' ? line.baselineY : line.y, line.baselineY + line.fontSize * 0.22])),
	...lines.map(line => [line.x, line.x + line.width, line.y - 1, line.y + 1])];

export function roomToSign(primitives, x, y) {
	const {textLines = [], lines = []} = primitives || {}, foot = [...textLines.flatMap(line => wordsOf(line).filter(([word]) => /^_{4,}/.test(word)).map(([, from, to]) => [from, to, line.baselineY])),
		...lines.filter(line => hasLabel(line, textLines)).map(line => [line.x, line.x + line.width, line.y])].filter(([from, to, at]) => x > from - 4 && x < to + 4 && at > y - 4 && at < y + 24).sort((a, b) => a[2] - b[2])[0];
	if (!foot) return null;
	const [from, to, at] = foot, {y: top, width, height} = clearOfOthers({x: from, y: at - 40, width: to - from, height: 44}, printedInk(textLines, lines));
	return height < 10 ? null : {x: from, y: Math.max(6, top), width, height: height - Math.max(0, 6 - top)};
}

export function detectPdfPageSignatureBoxes(primitives, pageIndex = 0, startIndex = 1) {
	const {width: pageW, height: pageH, textLines = [], rects = [], sigWidgets = []} = primitives;
	const blankRow = line => /^[_\s]+$/.test(line.text || ''), lines = [...primitives.lines || [], ...textLines.filter(blankRow).flatMap(line =>
		wordsOf(line).filter(([word]) => word.length > 3).map(([, x, to]) => ({x, y: line.baselineY + 1, width: to - x})))];
	const boxes = [];
	let seq = startIndex;
	const ink = printedInk(textLines, lines);
	const place = ({under, ...box}) => clampBox(clearOfOthers({...box, under}, ink), 14);
	const clampBox = (b, least = 30) => {
		const x = Math.max(8, Math.min(pageW - 60, Math.round(b.x * 10) / 10));
		const y = Math.max(6, Math.min(pageH - 28, Math.round(b.y * 10) / 10));
		const width = Math.max(72, Math.min(pageW - x - 8, Math.round(b.width * 10) / 10));
		const height = Math.max(least, Math.min(pageH - y - 6, Math.round(b.height * 10) / 10));
		return {...b, x, y, width, height};
	};
	const overlapsAny = cand => boxes.some(b => {
		const ix = Math.max(0, Math.min(b.x + b.width, cand.x + cand.width) - Math.max(b.x, cand.x));
		const iy = Math.max(0, Math.min(b.y + b.height, cand.y + cand.height) - Math.max(b.y, cand.y));
		return ix * iy > Math.min(b.width * b.height, cand.width * cand.height) * 0.25;
	});

	for (const w of sigWidgets) {
		const box = clampBox({
			id: `pdf-sig-${pageIndex + 1}-${seq++}`,
			pageIndex,
			x: w.x,
			y: w.y,
			width: w.width,
			height: Math.max(34, w.height),
			label: w.label || 'Signature',
			signed: false,
			strokes: [],
			date: '',
		});
		if (!overlapsAny(box)) boxes.push(box);
	}

	const usedRects = new Set();
	const usedLines = new Set();

	for (const tl of textLines) {
		const txt = tl.text;
		if (!txt) continue;
		if (saysWhoSigned(txt)) continue;
		const hasKeyword = LABEL_KEYWORD_RE.test(txt);
		const underMatch = /_{4,}/.exec(txt);
		if (!hasKeyword && !(underMatch && /^X\s*_{4,}$/i.test(txt.trim()))) continue;
		if (txt.length > 72 && !underMatch && !/:/.test(txt)) continue;

		const labelPart = underMatch ? txt.slice(0, underMatch.index) : txt;
		const label = cleanLabel(labelPart);

		let bestRect = null, bestRectScore = Infinity, bestRectIdx = -1;
		rects.forEach((r, idx) => {
			if (usedRects.has(idx)) return;
			const sameRow = Math.abs((r.y + r.height / 2) - (tl.y + tl.height / 2)) <= Math.max(r.height, 36);
			const rightGap = r.x - (tl.x + tl.width);
			if (sameRow && rightGap >= -16 && rightGap <= 140) {
				const score = Math.abs(rightGap);
				if (score < bestRectScore) { bestRect = r; bestRectScore = score; bestRectIdx = idx; }
			}
			const horizOverlap = Math.min(r.x + r.width, tl.x + tl.width + 120) - Math.max(r.x, tl.x - 24);
			const belowGap = r.y - (tl.y + tl.height);
			const aboveGap = tl.y - (r.y + r.height);
			if (horizOverlap >= 24 && belowGap >= -tl.height - 8 && belowGap <= 64) {
				const score = Math.abs(belowGap) + 10;
				if (score < bestRectScore) { bestRect = r; bestRectScore = score; bestRectIdx = idx; }
			} else if (horizOverlap >= 24 && aboveGap >= -8 && aboveGap <= 28) {
				const score = Math.abs(aboveGap) + 15;
				if (score < bestRectScore) { bestRect = r; bestRectScore = score; bestRectIdx = idx; }
			}
		});
		if (bestRect) {
			usedRects.add(bestRectIdx);
			const box = clampBox({
				id: `pdf-sig-${pageIndex + 1}-${seq++}`,
				pageIndex,
				x: bestRect.x,
				y: bestRect.y,
				width: bestRect.width,
				height: bestRect.height,
				label,
				signed: false,
				strokes: [],
				date: '',
			});
			if (!overlapsAny(box)) boxes.push(box);
			continue;
		}

		let bestLine = null, bestLineScore = Infinity, bestLineIdx = -1;
		lines.forEach((ln, idx) => {
			if (usedLines.has(idx)) return;
			const dyFromBaseline = ln.y - tl.baselineY;
			const rightGap = ln.x - (tl.x + tl.width);
			if (Math.abs(dyFromBaseline) <= tl.fontSize * 1.1 && rightGap >= -20 && rightGap <= 120) {
				const score = Math.abs(dyFromBaseline) + Math.max(0, rightGap) * 0.25;
				if (score < bestLineScore) { bestLine = ln; bestLineScore = score; bestLineIdx = idx; }
			}
			const horizNear = Math.min(ln.x + ln.width, tl.x + tl.width + 140) - Math.max(ln.x, tl.x - 20) >= 20;
			if (horizNear && dyFromBaseline > 4 && dyFromBaseline <= 68) {
				const score = dyFromBaseline + 12;
				if (score < bestLineScore) { bestLine = ln; bestLineScore = score; bestLineIdx = idx; }
			}
			const aboveDist = tl.y - ln.y;
			if (horizNear && aboveDist >= -2 && aboveDist <= 26) {
				const score = Math.abs(aboveDist) + 8;
				if (score < bestLineScore) { bestLine = ln; bestLineScore = score; bestLineIdx = idx; }
			}
		});
		if (bestLine) {
			usedLines.add(bestLineIdx);
			const boxH = 46;
			const box = place({
				id: `pdf-sig-${pageIndex + 1}-${seq++}`,
				pageIndex,
				x: bestLine.x,
				y: bestLine.y - boxH + 4,
				width: bestLine.width,
				height: boxH,
				label,
				signed: false,
				strokes: [],
				date: '',
			});
			if (!overlapsAny(box)) boxes.push(box);
			continue;
		}

		if (underMatch) {
			const words = wordsOf(tl), isBlank = ([word]) => /^_{4,}/.test(word), blanks = words.filter(isBlank), used = new Set();
			let before = 0;
			for (const blank of blanks) {
				const at = words.indexOf(blank), text = words.slice(before, at).map(([word]) => word).join(' ');
				before = at + 1;
				if (LABEL_KEYWORD_RE.test(text) || /(?:^|\s)X$/i.test(text)) used.add([blank, text]);
			}
			if (!used.size) used.add([blanks.at(-1), txt.slice(0, underMatch.index) || txt]);
			for (const [[, from, to], text] of used) {
				const boxH = 44, alone = blanks.length === 1;
				const box = place({
					id: `pdf-sig-${pageIndex + 1}-${seq++}`,
					pageIndex,
					x: from,
					y: tl.baselineY - boxH + 4,
					width: alone ? Math.max(140, to - from) : to - from,
					height: boxH,
					label: cleanLabel(text),
					signed: false,
					strokes: [],
					date: '',
				});
				if (!overlapsAny(box)) boxes.push(box);
			}
			continue;
		}

		const boxH = 46, beside = {x: tl.x + tl.width + 10, y: tl.baselineY - boxH + 6}, below = {x: tl.x, y: tl.baselineY + 6, under: true};
		const at = spot => place({
			id: `pdf-sig-${pageIndex + 1}-${seq}`,
			pageIndex,
			width: 200,
			height: boxH,
			label,
			signed: false,
			strokes: [],
			date: '',
			...spot,
		});
		const hasRightRoom = pageW - (tl.x + tl.width) >= 170, first = at(hasRightRoom && /:\s*$/.test(txt) ? beside : below);
		const box = first.height < 24 && hasRightRoom ? at(beside) : first;
		seq++;
		if (!overlapsAny(box)) boxes.push(box);
	}

	return boxes.filter(box => !(primitives.signed || []).some(ink => { const x = ink.x + ink.width / 2, y = ink.y + ink.height / 2;
		return x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height; }));
}

export async function detectPdfDocumentSignatures(pdfDoc, opsEnum) {
	const all = [];
	let seq = 1;
	for (let p = 1; p <= pdfDoc.numPages; p++) {
		const page = await pdfDoc.getPage(p);
		const primitives = await extractPdfPagePrimitives(page, opsEnum);
		const boxes = detectPdfPageSignatureBoxes(primitives, p - 1, seq);
		seq += boxes.length;
		all.push(...boxes);
	}
	return all;
}
