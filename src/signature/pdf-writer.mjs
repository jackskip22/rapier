// SPDX-License-Identifier: AGPL-3.0-only
import {signingPenPath} from '../draw/pen-path.mjs';
import {NOT_CONFIRMED, findMarkdownSignatureBoxes, normalizeSignatureBox, normalizeSignatureStrokes} from './box.mjs';
import {drawnMarkdown, numberNotes} from './drawn.mjs';
import {codeFence} from './lines.mjs';
import {FIRST_MARK, LOOKS, TAGS, endTags, lookLines, lookMark} from './looks.mjs';
import {decodeEntities, pictureName, pictureSources, readPicture, splitPictures} from './pictures.mjs';
import {asWritten, inlineRuns, plainInline} from './inline.mjs';
import {signedBy} from './signed-by.mjs';
import {deflateBytes, lettersFor} from './pdf-letters.mjs';
import {isRightToLeft} from './right-to-left.mjs';

const encoder = new TextEncoder();
const latin1Decoder = new TextDecoder('latin1');

const fmtNum = n => {
	const v = Math.round(Number(n) * 1000) / 1000;
	return Object.is(v, -0) ? '0' : String(v);
};

export function encodePdfLiteralString(value) {
	const str = String(value ?? '');
	let asciiSafe = true;
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		if (code > 0x7e || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
			asciiSafe = false;
			break;
		}
	}
	if (asciiSafe) {
		const escaped = str
			.replace(/\\/g, '\\\\')
			.replace(/\(/g, '\\(')
			.replace(/\)/g, '\\)')
			.replace(/\r/g, '\\r')
			.replace(/\n/g, '\\n');
		return '(' + escaped + ')';
	}
	let hex = 'FEFF';
	for (let i = 0; i < str.length; i++) {
		hex += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
	}
	return '<' + hex + '>';
}

export function formatPdfDate(input) {
	const ms = typeof input === 'number' ? input : Date.parse(String(input || ''));
	if (!Number.isFinite(ms)) return '';
	const d = new Date(ms);
	const pad = (n, w = 2) => String(n).padStart(w, '0');
	return 'D:' +
		pad(d.getUTCFullYear(), 4) +
		pad(d.getUTCMonth() + 1) +
		pad(d.getUTCDate()) +
		pad(d.getUTCHours()) +
		pad(d.getUTCMinutes()) +
		pad(d.getUTCSeconds()) + 'Z';
}

function decodePdfStringToken(raw) {
	if (!raw) return '';
	if (raw.startsWith('(') && raw.endsWith(')')) {
		const inner = raw.slice(1, -1);
		let out = '';
		for (let i = 0; i < inner.length; i++) {
			const ch = inner[i];
			if (ch !== '\\') { out += ch; continue; }
			const next = inner[++i];
			if (next === undefined) break;
			if (next === 'n') out += '\n';
			else if (next === 'r') out += '\r';
			else if (next === 't') out += '\t';
			else if (next === 'b') out += '\b';
			else if (next === 'f') out += '\f';
			else if (next >= '0' && next <= '7') {
				let oct = next;
				while (oct.length < 3 && inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
				out += String.fromCharCode(parseInt(oct, 8));
			} else out += next;
		}
		if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
			let u16 = '';
			for (let i = 2; i + 1 < out.length; i += 2) {
				u16 += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
			}
			return u16;
		}
		return out;
	}
	if (raw.startsWith('<') && raw.endsWith('>')) {
		const clean = raw.slice(1, -1).replace(/\s+/g, '');
		const padded = clean.length % 2 ? clean + '0' : clean;
		const bytes = new Uint8Array(padded.length / 2);
		for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
		if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
			let u16 = '';
			for (let i = 2; i + 1 < bytes.length; i += 2) u16 += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
			return u16;
		}
		return latin1Decoder.decode(bytes);
	}
	return raw;
}

export function svgPathToPdfOperators(d, mapPoint) {
	const tokens = String(d || '').match(/[A-Za-z]|[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g) || [];
	const counts = {M: 2, L: 2, Q: 4, T: 2, C: 6};
	let at = 0, cmd = '', prev = '', x = 0, y = 0, startX = 0, startY = 0, qx = 0, qy = 0, out = '';
	const emitPt = (op, pts) => {
		const flat = [];
		for (let i = 0; i < pts.length; i += 2) {
			const [px, py] = mapPoint(pts[i], pts[i + 1]);
			flat.push(fmtNum(px), fmtNum(py));
		}
		out += flat.join(' ') + ' ' + op + '\n';
	};
	while (at < tokens.length) {
		if (/^[A-Za-z]$/.test(tokens[at])) cmd = tokens[at++];
		if (!cmd) break;
		const upper = cmd.toUpperCase(), rel = cmd !== upper;
		if (upper === 'Z') {
			out += 'h\n';
			x = startX; y = startY; prev = 'Z'; cmd = '';
			continue;
		}
		const arity = counts[upper];
		if (!arity || at + arity > tokens.length) break;
		const p = tokens.slice(at, at + arity).map(Number);
		at += arity;
		const ax = idx => p[idx] + (rel ? x : 0);
		const ay = idx => p[idx] + (rel ? y : 0);
		if (upper === 'M' || upper === 'L') {
			const nx = ax(0), ny = ay(1);
			emitPt(upper === 'M' ? 'm' : 'l', [nx, ny]);
			if (upper === 'M') { startX = nx; startY = ny; cmd = rel ? 'l' : 'L'; }
			x = nx; y = ny;
		} else if (upper === 'Q' || upper === 'T') {
			const cx = upper === 'Q' ? ax(0) : (prev === 'Q' || prev === 'T' ? 2 * x - qx : x);
			const cy = upper === 'Q' ? ay(1) : (prev === 'Q' || prev === 'T' ? 2 * y - qy : y);
			const nx = ax(upper === 'Q' ? 2 : 0), ny = ay(upper === 'Q' ? 3 : 1);
			emitPt('c', [
				x + (cx - x) * (2 / 3), y + (cy - y) * (2 / 3),
				nx + (cx - nx) * (2 / 3), ny + (cy - ny) * (2 / 3),
				nx, ny,
			]);
			qx = cx; qy = cy; x = nx; y = ny;
		} else if (upper === 'C') {
			const nx = ax(4), ny = ay(5);
			emitPt('c', [ax(0), ay(1), ax(2), ay(3), nx, ny]);
			x = nx; y = ny;
		}
		prev = upper;
	}
	return out;
}


function isPdfWs(ch) {
	return ch === 0x00 || ch === 0x09 || ch === 0x0a || ch === 0x0c || ch === 0x0d || ch === 0x20;
}

function skipWsAndComments(str, pos) {
	while (pos < str.length) {
		const c = str.charCodeAt(pos);
		if (isPdfWs(c)) { pos++; continue; }
		if (c === 0x25  ) {
			while (pos < str.length && str.charCodeAt(pos) !== 0x0a && str.charCodeAt(pos) !== 0x0d) pos++;
			continue;
		}
		break;
	}
	return pos;
}

function readPdfRawValue(str, startPos) {
	let pos = skipWsAndComments(str, startPos);
	if (pos >= str.length) return null;
	const begin = pos;
	const c = str.charCodeAt(pos);
	if (c === 0x3c && str.charCodeAt(pos + 1) === 0x3c) {
		let depth = 0;
		while (pos < str.length) {
			pos = skipWsAndComments(str, pos);
			if (str.startsWith('<<', pos)) { depth++; pos += 2; }
			else if (str.startsWith('>>', pos)) { depth--; pos += 2; if (depth === 0) return {raw: str.slice(begin, pos), end: pos}; }
			else if (str[pos] === '(') { pos = skipLiteralString(str, pos); }
			else if (str[pos] === '<') { const gt = str.indexOf('>', pos + 1); pos = gt < 0 ? str.length : gt + 1; }
			else pos++;
		}
		return null;
	}
	if (c === 0x5b) {
		let depth = 0;
		while (pos < str.length) {
			pos = skipWsAndComments(str, pos);
			if (str[pos] === '[') { depth++; pos++; }
			else if (str[pos] === ']') { depth--; pos++; if (depth === 0) return {raw: str.slice(begin, pos), end: pos}; }
			else if (str[pos] === '(') { pos = skipLiteralString(str, pos); }
			else if (str.startsWith('<<', pos)) { const sub = readPdfRawValue(str, pos); pos = sub ? sub.end : str.length; }
			else pos++;
		}
		return null;
	}
	if (c === 0x28) {
		const end = skipLiteralString(str, pos);
		return {raw: str.slice(begin, end), end};
	}
	if (c === 0x3c) {
		const gt = str.indexOf('>', pos + 1);
		const end = gt < 0 ? str.length : gt + 1;
		return {raw: str.slice(begin, end), end};
	}
	if (c === 0x2f) {
		pos++;
		while (pos < str.length && !isPdfWs(str.charCodeAt(pos)) && !'()<>[]{}/%'.includes(str[pos])) pos++;
		return {raw: str.slice(begin, pos), end: pos};
	}
	const refMatch = /^(\d+)\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(str.slice(pos, pos + 48));
	if (refMatch) {
		const end = pos + refMatch[0].length;
		return {raw: `${refMatch[1]} ${refMatch[2]} R`, end, ref: {num: Number(refMatch[1]), gen: Number(refMatch[2])}};
	}
	while (pos < str.length && !isPdfWs(str.charCodeAt(pos)) && !'()<>[]{}/%'.includes(str[pos])) pos++;
	return {raw: str.slice(begin, pos), end: pos};
}

function skipLiteralString(str, pos) {
	let depth = 0;
	while (pos < str.length) {
		const ch = str[pos++];
		if (ch === '\\') { pos++; continue; }
		if (ch === '(') depth++;
		else if (ch === ')') { depth--; if (depth <= 0) break; }
	}
	return pos;
}

function parsePdfDict(dictRaw) {
	const entries = new Map();
	if (!dictRaw || !dictRaw.startsWith('<<')) return entries;
	let pos = 2;
	const limit = dictRaw.length - 2;
	while (pos < limit) {
		pos = skipWsAndComments(dictRaw, pos);
		if (pos >= limit || dictRaw.startsWith('>>', pos)) break;
		if (dictRaw[pos] !== '/') { pos++; continue; }
		const keyStart = pos;
		const keyTok = readPdfRawValue(dictRaw, pos);
		if (!keyTok) break;
		const valTok = readPdfRawValue(dictRaw, keyTok.end);
		if (!valTok) break;
		entries.set(keyTok.raw, {raw: valTok.raw, keyStart, valEnd: valTok.end, ref: valTok.ref || null});
		pos = valTok.end;
	}
	return entries;
}

function parseNumberArray(raw) {
	if (!raw || !raw.startsWith('[')) return null;
	const nums = raw.slice(1, -1).trim().split(/\s+/).filter(Boolean).map(Number);
	return nums.length && nums.every(Number.isFinite) ? nums : null;
}

function parseRefsFromArrayOrRef(raw) {
	const trimmed = String(raw || '').trim();
	const refs = [];
	for (const m of trimmed.matchAll(/(\d+)\s+(\d+)\s+R\b/g)) {
		refs.push(`${m[1]} ${m[2]} R`);
	}
	return refs;
}

async function inflateFlate(bytes, predictor = 1, columns = 1) {
	const ds = new DecompressionStream('deflate');
	const writer = ds.writable.getWriter();
	writer.write(bytes);
	writer.close();
	const raw = new Uint8Array(await new Response(ds.readable).arrayBuffer());
	if (predictor < 10) return raw;
	const rowBytes = columns;
	const stride = rowBytes + 1;
	const rows = Math.floor(raw.length / stride);
	const out = new Uint8Array(rows * rowBytes);
	for (let r = 0; r < rows; r++) {
		const filter = raw[r * stride];
		const srcOff = r * stride + 1;
		const dstOff = r * rowBytes;
		const prevOff = (r - 1) * rowBytes;
		for (let c = 0; c < rowBytes; c++) {
			const x = raw[srcOff + c];
			const left = c > 0 ? out[dstOff + c - 1] : 0;
			const up = r > 0 ? out[prevOff + c] : 0;
			const upLeft = r > 0 && c > 0 ? out[prevOff + c - 1] : 0;
			if (filter === 0) out[dstOff + c] = x;
			else if (filter === 1) out[dstOff + c] = (x + left) & 0xff;
			else if (filter === 2) out[dstOff + c] = (x + up) & 0xff;
			else if (filter === 3) out[dstOff + c] = (x + ((left + up) >> 1)) & 0xff;
			else if (filter === 4) {
				const p = left + up - upLeft;
				const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
				const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
				out[dstOff + c] = (x + pr) & 0xff;
			} else out[dstOff + c] = x;
		}
	}
	return out;
}

async function readIndirectStreamAt(bytes, str, offset) {
	const headerMatch = /^\s*(\d+)\s+(\d+)\s+obj\b/.exec(str.slice(offset, offset + 64));
	if (!headerMatch) throw new Error('Invalid PDF indirect object at offset ' + offset);
	const afterHeader = offset + headerMatch[0].length;
	const dictTok = readPdfRawValue(str, afterHeader);
	if (!dictTok || !dictTok.raw.startsWith('<<')) throw new Error('Expected PDF dictionary at offset ' + offset);
	const dict = parsePdfDict(dictTok.raw);
	let streamPos = skipWsAndComments(str, dictTok.end);
	if (!str.startsWith('stream', streamPos)) return {dict, dictRaw: dictTok.raw, stream: null};
	streamPos += 6;
	if (str[streamPos] === '\r' && str[streamPos + 1] === '\n') streamPos += 2;
	else if (str[streamPos] === '\n' || str[streamPos] === '\r') streamPos += 1;
	const lenRaw = dict.get('/Length')?.raw;
	let streamLen = Number(lenRaw);
	if (!Number.isFinite(streamLen)) {
		const endIdx = str.indexOf('endstream', streamPos);
		streamLen = endIdx < 0 ? 0 : endIdx - streamPos;
	}
	let rawBytes = bytes.subarray(streamPos, streamPos + streamLen);
	const filter = dict.get('/Filter')?.raw || '';
	if (filter.includes('/FlateDecode')) {
		const parmsRaw = dict.get('/DecodeParms')?.raw || '';
		const parms = parmsRaw.startsWith('<<') ? parsePdfDict(parmsRaw) : new Map();
		const predictor = Number(parms.get('/Predictor')?.raw || 1);
		const columns = Number(parms.get('/Columns')?.raw || 1);
		rawBytes = await inflateFlate(rawBytes, predictor, columns);
	}
	return {dict, dictRaw: dictTok.raw, stream: rawBytes};
}

async function parsePdfStructure(bytes) {
	if (bytes.length < 32 || latin1Decoder.decode(bytes.subarray(0, 5)) !== '%PDF-') {
		throw new Error('Not a valid PDF file');
	}
	const str = latin1Decoder.decode(bytes);
	const tailStart = Math.max(0, str.length - 4096);
	const tail = str.slice(tailStart);
	const sxMatches = [...tail.matchAll(/startxref\s+(\d+)/g)];
	if (!sxMatches.length) throw new Error('PDF is missing startxref');
	const latestXrefOffset = Number(sxMatches.at(-1)[1]);

	const objects = new Map();
	let usesXrefStream = false;
	let maxSize = 0;
	let rootRef = null, infoRef = null, idRaw = null;

	const visitedXrefs = new Set();
	let curXref = latestXrefOffset;
	let isFirst = true;

	while (Number.isFinite(curXref) && curXref >= 0 && curXref < str.length && !visitedXrefs.has(curXref)) {
		visitedXrefs.add(curXref);
		const pos = skipWsAndComments(str, curXref);
		if (str.startsWith('xref', pos)) {
			let p = skipWsAndComments(str, pos + 4);
			while (p < str.length && !str.startsWith('trailer', p)) {
				const sub = /^(\d+)\s+(\d+)/.exec(str.slice(p, p + 48));
				if (!sub) break;
				const firstId = Number(sub[1]), count = Number(sub[2]);
				p = skipWsAndComments(str, p + sub[0].length);
				for (let k = 0; k < count; k++) {
					const line = /^(\d{10})\s+(\d{5})\s+([nf])/.exec(str.slice(p, p + 24));
					if (!line) break;
					const objId = firstId + k;
					if (!objects.has(objId)) {
						if (line[3] === 'n') objects.set(objId, {type: 'uncompressed', offset: Number(line[1]), gen: Number(line[2])});
						else objects.set(objId, {type: 'free'});
					}
					const nl = str.indexOf('\n', p);
					p = nl < 0 ? p + 20 : nl + 1;
					p = skipWsAndComments(str, p);
				}
			}
			const trIdx = str.indexOf('trailer', p);
			if (trIdx < 0) break;
			const trTok = readPdfRawValue(str, trIdx + 7);
			if (!trTok) break;
			const trDict = parsePdfDict(trTok.raw);
			if (trDict.has('/Encrypt')) throw new Error('Encrypted PDFs cannot be signed without unlocking first');
			const sz = Number(trDict.get('/Size')?.raw || 0);
			if (sz > maxSize) maxSize = sz;
			if (!rootRef && trDict.get('/Root')) rootRef = trDict.get('/Root').raw;
			if (!infoRef && trDict.get('/Info')) infoRef = trDict.get('/Info').raw;
			if (!idRaw && trDict.get('/ID')) idRaw = trDict.get('/ID').raw;
			curXref = trDict.has('/Prev') ? Number(trDict.get('/Prev').raw) : NaN;
		} else {
			if (isFirst) usesXrefStream = true;
			const {dict, stream} = await readIndirectStreamAt(bytes, str, pos);
			if (dict.has('/Encrypt')) throw new Error('Encrypted PDFs cannot be signed without unlocking first');
			const sz = Number(dict.get('/Size')?.raw || 0);
			if (sz > maxSize) maxSize = sz;
			if (!rootRef && dict.get('/Root')) rootRef = dict.get('/Root').raw;
			if (!infoRef && dict.get('/Info')) infoRef = dict.get('/Info').raw;
			if (!idRaw && dict.get('/ID')) idRaw = dict.get('/ID').raw;
			const w = parseNumberArray(dict.get('/W')?.raw) || [1, 4, 1];
			const idxArr = parseNumberArray(dict.get('/Index')?.raw) || [0, sz];
			const entryLen = w[0] + w[1] + w[2];
			if (stream && entryLen > 0) {
				let byteAt = 0;
				const readField = (len, defVal) => {
					if (len === 0) return defVal;
					let v = 0;
					for (let b = 0; b < len; b++) v = v * 256 + (stream[byteAt++] || 0);
					return v;
				};
				for (let s = 0; s < idxArr.length; s += 2) {
					const firstId = idxArr[s], count = idxArr[s + 1];
					for (let k = 0; k < count && byteAt + entryLen <= stream.length; k++) {
						const t = readField(w[0], 1);
						const f2 = readField(w[1], 0);
						const f3 = readField(w[2], 0);
						const objId = firstId + k;
						if (!objects.has(objId)) {
							if (t === 1) objects.set(objId, {type: 'uncompressed', offset: f2, gen: f3});
							else if (t === 2) objects.set(objId, {type: 'compressed', stmObj: f2, index: f3, gen: 0});
							else objects.set(objId, {type: 'free'});
						}
					}
				}
			}
			curXref = dict.has('/Prev') ? Number(dict.get('/Prev').raw) : NaN;
		}
		isFirst = false;
	}

	if (!rootRef) throw new Error('PDF trailer is missing /Root');
	for (const k of objects.keys()) if (k >= maxSize) maxSize = k + 1;

	const objStreamCache = new Map();
	async function readObjectRaw(objNum) {
		const rec = objects.get(objNum);
		if (!rec || rec.type === 'free') return null;
		if (rec.type === 'uncompressed') {
			const headerMatch = /^\s*\d+\s+\d+\s+obj\b/.exec(str.slice(rec.offset, rec.offset + 64));
			if (!headerMatch) return null;
			const val = readPdfRawValue(str, rec.offset + headerMatch[0].length);
			return val ? {raw: val.raw, gen: rec.gen || 0} : null;
		}
		if (rec.type === 'compressed') {
			let parsedStm = objStreamCache.get(rec.stmObj);
			if (!parsedStm) {
				const stmEntry = objects.get(rec.stmObj);
				if (!stmEntry || stmEntry.type !== 'uncompressed') return null;
				const {dict, stream} = await readIndirectStreamAt(bytes, str, stmEntry.offset);
				const first = Number(dict.get('/First')?.raw || 0);
				const n = Number(dict.get('/N')?.raw || 0);
				const text = latin1Decoder.decode(stream);
				const headerTokens = text.slice(0, first).trim().split(/\s+/).map(Number);
				const map = new Map();
				for (let i = 0; i < n * 2 && i + 1 < headerTokens.length; i += 2) {
					const id = headerTokens[i];
					const off = first + headerTokens[i + 1];
					const nextOff = i + 3 < headerTokens.length && i + 2 < n * 2 ? first + headerTokens[i + 3] : text.length;
					map.set(id, text.slice(off, nextOff).trim());
				}
				parsedStm = map;
				objStreamCache.set(rec.stmObj, parsedStm);
			}
			const raw = parsedStm.get(objNum);
			return raw ? {raw, gen: 0} : null;
		}
		return null;
	}

	async function resolveVal(rawVal) {
		if (!rawVal) return null;
		const refMatch = /^(\d+)\s+(\d+)\s+R$/.exec(rawVal.trim());
		if (!refMatch) return rawVal;
		const obj = await readObjectRaw(Number(refMatch[1]));
		return obj ? obj.raw : null;
	}

	const rootNum = Number(/^(\d+)/.exec(rootRef)[1]);
	const rootObj = await readObjectRaw(rootNum);
	if (!rootObj) throw new Error('Could not read PDF /Catalog object');
	const rootDict = parsePdfDict(rootObj.raw);
	const pagesRefRaw = rootDict.get('/Pages')?.raw;
	if (!pagesRefRaw) throw new Error('PDF /Catalog is missing /Pages');

	const pages = [];
	const visitedNodes = new Set();
	async function walkPages(refRaw, inherited) {
		const m = /^(\d+)\s+(\d+)\s+R$/.exec(refRaw.trim());
		if (!m) return;
		const num = Number(m[1]), gen = Number(m[2]);
		if (visitedNodes.has(num)) return;
		visitedNodes.add(num);
		const obj = await readObjectRaw(num);
		if (!obj || !obj.raw.startsWith('<<')) return;
		const dict = parsePdfDict(obj.raw);
		const mediaBox = parseNumberArray(await resolveVal(dict.get('/MediaBox')?.raw)) || inherited.mediaBox;
		const cropBox = parseNumberArray(await resolveVal(dict.get('/CropBox')?.raw)) || inherited.cropBox;
		const rotRaw = await resolveVal(dict.get('/Rotate')?.raw);
		const rotate = rotRaw != null && Number.isFinite(Number(rotRaw)) ? Number(rotRaw) : inherited.rotate;
		const resourcesRaw = dict.get('/Resources')?.raw || inherited.resourcesRaw;
		const type = dict.get('/Type')?.raw;
		if (type === '/Pages' || dict.has('/Kids')) {
			const kidsRaw = await resolveVal(dict.get('/Kids')?.raw);
			for (const kidRef of parseRefsFromArrayOrRef(kidsRaw)) {
				await walkPages(kidRef, {mediaBox, cropBox, rotate, resourcesRaw});
			}
		} else {
			pages.push({
				num,
				gen,
				dictRaw: obj.raw,
				dict,
				mediaBox: mediaBox || [0, 0, 612, 792],
				cropBox: cropBox || null,
				rotate: rotate || 0,
				inheritedResourcesRaw: !dict.has('/Resources') ? resourcesRaw : null,
			});
		}
	}
	await walkPages(pagesRefRaw, {mediaBox: [0, 0, 612, 792], cropBox: null, rotate: 0, resourcesRaw: null});

	return {
		latestXrefOffset,
		usesXrefStream,
		maxSize,
		rootRef,
		infoRef,
		idRaw,
		pages,
		resolveVal,
		readObjectRaw,
	};
}

function replaceOrSetDictEntry(dictRaw, dict, key, newValRaw) {
	const existing = dict.get(key);
	if (existing) {
		return dictRaw.slice(0, existing.keyStart) + key + ' ' + newValRaw + dictRaw.slice(existing.valEnd);
	}
	const closeIdx = dictRaw.lastIndexOf('>>');
	return dictRaw.slice(0, closeIdx) + ' ' + key + ' ' + newValRaw + ' >>';
}

function makeViewportToPdfMapper(pageInfo) {
	const box = pageInfo.cropBox || pageInfo.mediaBox || [0, 0, 612, 792];
	const [xMin, yMin, xMax, yMax] = box;
	const rot = ((pageInfo.rotate % 360) + 360) % 360;
	return (vx, vy) => {
		if (rot === 90) return [xMin + vy, yMin + vx];
		if (rot === 180) return [xMax - vx, yMin + vy];
		if (rot === 270) return [xMax - vy, yMax - vx];
		return [xMin + vx, yMax - vy];
	};
}

function rotationTextMatrix(rotate, px, py) {
	const rot = ((Number(rotate || 0) % 360) + 360) % 360;
	const x = fmtNum(px), y = fmtNum(py);
	if (rot === 90) return `0 1 -1 0 ${x} ${y}`;
	if (rot === 180) return `-1 0 0 -1 ${x} ${y}`;
	if (rot === 270) return `0 -1 1 0 ${x} ${y}`;
	return `1 0 0 1 ${x} ${y}`;
}

async function pdfStreamBody(dictionary, data) {
	const bytes = typeof data === 'string' ? encoder.encode(data) : data, packed = await deflateBytes(bytes);
	const head = encoder.encode(`<< ${dictionary}${packed ? ' /Filter /FlateDecode' : ''} /Length ${(packed || bytes).length} >>\nstream\n`), tail = encoder.encode('\nendstream');
	const out = new Uint8Array(head.length + (packed || bytes).length + tail.length);
	out.set(head); out.set(packed || bytes, head.length); out.set(tail, out.length - tail.length);
	return out;
}

async function attachFontsToResources(pdf, pageInfo, fonts) {
	let resRaw = pageInfo.dict.get('/Resources')?.raw || pageInfo.inheritedResourcesRaw || '';
	if (resRaw && !resRaw.startsWith('<<')) resRaw = await pdf.resolveVal(resRaw) || '';
	if (!resRaw || !resRaw.startsWith('<<')) resRaw = '<< >>';
	const resDict = parsePdfDict(resRaw);
	let fontRaw = resDict.get('/Font')?.raw || '';
	if (fontRaw && !fontRaw.startsWith('<<')) fontRaw = await pdf.resolveVal(fontRaw) || '';
	if (!fontRaw || !fontRaw.startsWith('<<')) fontRaw = '<< >>';
	for (const [tag, id] of fonts) fontRaw = replaceOrSetDictEntry(fontRaw, parsePdfDict(fontRaw), '/' + tag, `${id} 0 R`);
	return replaceOrSetDictEntry(resRaw, resDict, '/Font', fontRaw);
}

function groupSubsections(entries) {
	const sorted = [...entries].sort((a, b) => a.id - b.id);
	const groups = [];
	for (const item of sorted) {
		const last = groups.at(-1);
		if (last && last.firstId + last.items.length === item.id) {
			last.items.push(item);
		} else {
			groups.push({firstId: item.id, items: [item]});
		}
	}
	return groups;
}

const signatureMark = id => '/RapierSig-' + id;
const WRITTEN = 0.82;
const share = (part, whole) => Math.round(Math.max(0, Math.min(100, part / whole * 100)));
function signatureRow(box, id, line, {x, width}, margin, across, font, at) {
	const w = share(width, across) || 1, left = Math.min(share(x - margin, across), 100 - w);
	return {line, layout: 'width=' + w + '%' + (left ? ' x=' + left + '%' : ''), font, at, box: normalizeSignatureBox({...box, id, signed: true})};
}
const signatureRows = rows => encodePdfLiteralString(JSON.stringify(rows).replace(/[^\x20-\x7e]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')));
const heldRows = info => { try { const rows = JSON.parse(info.RapierSignatures || '[]'); return Array.isArray(rows) ? rows : []; } catch (_) { return []; } };

export async function readPdfInfoFields(pdfBytes) {
	return infoFields(await parsePdfStructure(pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes)));
}

async function infoFields(pdf) {
	if (!pdf.infoRef) return {};
	const raw = await pdf.resolveVal(pdf.infoRef);
	if (!raw || !raw.startsWith('<<')) return {};
	const dict = parsePdfDict(raw);
	const out = {};
	for (const [k, v] of dict.entries()) {
		out[k.slice(1)] = decodePdfStringToken(v.raw);
	}
	return out;
}

export async function writeSignedPdf(originalBytes, boxes, info = null, textBoxes = null) {
	const orig = originalBytes instanceof Uint8Array ? originalBytes : new Uint8Array(originalBytes);
	const signedBoxes = (boxes || []).filter(b => Array.isArray(b?.strokes) && b.strokes.length > 0).map(box => ({...box}));
	const signerName = String(info?.signerName ?? '').replace(/\s+/g, ' ').trim();
	const nameTexts = signerName ? signedBoxes.map(box => ({
		box,
		pageIndex: box.pageIndex,
		x: box.x,
		y: box.y + box.height + (Number(box.nameOffset) || 1),
		foot: box.y + box.height,
		places: Array.isArray(box.namePlaces) && box.namePlaces.length && box.namePlaces.every(place => [place].flat().every(Number.isFinite)) ? box.namePlaces : null,
		width: Math.max(box.width, 180),
		fontSize: NAME_SIZE,
		text: signedBy(signerName, info.signerLanguage),
	})) : [];
	const rawTexts = [...(Array.isArray(textBoxes) ? textBoxes : (Array.isArray(info?.textBoxes) ? info.textBoxes : [])), ...nameTexts];
	const textItems = rawTexts.filter(t => t && (String(t.text ?? '').length > 0 || (t.isFormField && t.dirty)));
	const hasInfo = Boolean(info && (info.signedAt || info.documentSha256 || info.title || signerName));
	if (!signedBoxes.length && !textItems.length && !hasInfo) return orig;

	const pdf = await parsePdfStructure(orig);
	const rows = heldRows(await infoFields(pdf)), taken = new Set(rows.map(row => row?.box?.id));
	for (const [at, box] of signedBoxes.entries()) {
		const own = /^[\w-]{1,100}$/.test(box.id || '') ? box.id : 'sig-' + (at + 1);
		let id = own;
		for (let n = 2; taken.has(id); n++) id = own + '-' + n;
		taken.add(box.id = id);
	}
	const byPage = new Map();
	for (const box of signedBoxes) {
		const idx = Number(box.pageIndex ?? 0);
		if (idx < 0 || idx >= pdf.pages.length) throw new RangeError(`Signature pageIndex ${idx} out of bounds (0..${pdf.pages.length - 1})`);
		if (!byPage.has(idx)) byPage.set(idx, []);
		byPage.get(idx).push(box);
	}
	const textByPage = new Map();
	for (const item of textItems) {
		const idx = Number(item.pageIndex ?? 0);
		if (idx < 0 || idx >= pdf.pages.length) throw new RangeError(`Text box pageIndex ${idx} out of bounds (0..${pdf.pages.length - 1})`);
		if (!textByPage.has(idx)) textByPage.set(idx, []);
		textByPage.get(idx).push(item);
	}

	let nextObjId = Math.max(1, pdf.maxSize);
	const chunks = [orig];
	let cursor = orig.length;
	const pushBytes = buf => { chunks.push(buf); cursor += buf.length; };
	const pushText = txt => pushBytes(encoder.encode(txt));

	const lastByte = orig[orig.length - 1];
	if (lastByte !== 0x0a && lastByte !== 0x0d) pushText('\n');

	const updatedEntries = [];
	const writeObj = (id, gen, bodyBytesOrString) => {
		const offset = cursor;
		pushText(`${id} ${gen} obj\n`);
		if (typeof bodyBytesOrString === 'string') pushText(bodyBytesOrString);
		else pushBytes(bodyBytesOrString);
		pushText('\nendobj\n');
		updatedEntries.push({id, gen, offset});
	};

	const stringsOf = item => String(item.text ?? '').replace(/\r\n?/g, '\n');
	const letters = await lettersFor(textItems.map(stringsOf), `RapierSigL${pdf.maxSize}N`);

	let sigFontId = 0;
	const ensureSigFont = () => {
		if (!sigFontId) {
			sigFontId = nextObjId++;
			writeObj(sigFontId, 0, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
		}
		return sigFontId;
	};

	const touchedPages = new Set([...byPage.keys(), ...textByPage.keys()]);
	const written = [];
	for (const pageIdx of touchedPages) {
		const pageInfo = pdf.pages[pageIdx];
		const toPdf = makeViewportToPdfMapper(pageInfo);
		const pageBoxes = byPage.get(pageIdx) || [];
		const pageTexts = textByPage.get(pageIdx) || [];

		let streamOps = '';
		let pageUsedFont = false;
		for (const box of pageBoxes) {
			const padW = Number(box.svgWidth || box.width || 320);
			const padH = Number(box.svgHeight || box.height || 110);
			const scaleX = box.width / Math.max(1, padW);
			const scaleY = box.height / Math.max(1, padH);
			const [r, g, b] = Array.isArray(box.color) ? box.color : [0, 0, 0];
			const mapStrokePt = (sx, sy) => toPdf(box.x + sx * scaleX, box.y + sy * scaleY);

			streamOps += `${signatureMark(box.id)} BMC\nq\n${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} rg\n`;
			for (const stroke of box.strokes) {
				const d = signingPenPath(stroke);
				if (!d) continue;
				const ops = svgPathToPdfOperators(d, mapStrokePt);
				if (ops) streamOps += ops + 'f\n';
			}
			streamOps += 'Q\nEMC\n';
		}

		for (const item of pageTexts) {
			const rawStr = stringsOf(item);
			if (!rawStr.trim()) continue;
			ensureSigFont();
			pageUsedFont = true;
			let fontSize = item.lines ? Number(item.fontSize) : Math.max(6, Math.min(72, Number(item.fontSize) || 12));
			const padX = 2;
			const padTop = 2;
			let x = Number(item.x), y = Number(item.y), wrappedLines;
			const paragraphs = rawStr.split('\n');
			if (item.lines) fontSize *= Math.min(1, (Number(item.width) - padX * 2) / Math.max(1, ...item.lines.map(line => letters.width(line, fontSize))));
			const lineHeight = fontSize * 1.25;
			const wrap = width => { wrappedLines = paragraphs.flatMap(para => para ? letters.wrap(para, fontSize, Math.max(24, width - padX * 2)) : ['']); };
			if (item.lines) wrappedLines = item.lines; else wrap(Number(item.width || 180));
			const place = item.places?.[Math.min(wrappedLines.length, item.places.length) - 1];
			if (Array.isArray(place)) {
				wrap(place[1]);
				x += place[0]; y = item.foot - 3 - wrappedLines.length * lineHeight;
			} else if (place !== undefined) y = item.foot + place;
			const singleCentered = Boolean(item.isFormField && !item.multiline && wrappedLines.length === 1);
			const firstBaselineY = singleCentered
				? (Number(item.y) + Number(item.height || fontSize * 1.4) / 2 + fontSize * 0.34)
				: (y + padTop + fontSize * 0.88);
			const [r, g, b] = Array.isArray(item.color) ? item.color : [0, 0, 0];
			streamOps += `${item.box ? signatureMark(item.box.id) + ' BMC\n' : ''}q\n${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} rg\n`;
			for (let li = 0; li < wrappedLines.length; li++) {
				const lineText = wrappedLines[li];
				if (!lineText) continue;
				const [px, py] = toPdf(x + padX, firstBaselineY + li * lineHeight);
				streamOps += `BT\n${rotationTextMatrix(pageInfo.rotate, px, py)} Tm\n${letters.show(lineText, fontSize, 'RapierSigF1')}\nET\n`;
			}
			streamOps += item.box ? 'Q\nEMC\n' : 'Q\n';
		}

		if (streamOps) written.push({pageInfo, streamOps, pageUsedFont});
	}

	const faceEntries = await letters.write({
		add(body) { const id = nextObjId++; writeObj(id, 0, body); return id; },
		async stream(dictionary, data) {
			const id = nextObjId++;
			writeObj(id, 0, await pdfStreamBody(dictionary, data));
			return id;
		},
	});
	for (const {pageInfo, streamOps, pageUsedFont} of written) {
		const existingContentsEntry = pageInfo.dict.get('/Contents');
		let contentRefs = [];
		if (existingContentsEntry) {
			if (existingContentsEntry.raw.startsWith('[')) {
				contentRefs = parseRefsFromArrayOrRef(existingContentsEntry.raw);
			} else if (existingContentsEntry.ref) {
				const targetRaw = await pdf.resolveVal(existingContentsEntry.raw);
				if (targetRaw && targetRaw.trim().startsWith('[')) {
					contentRefs = parseRefsFromArrayOrRef(targetRaw);
				} else {
					contentRefs = [existingContentsEntry.raw];
				}
			}
		}

		let newContentsArrayRaw;
		if (contentRefs.length) {
			const guardId = nextObjId++;
			const guardBody = 'q\n';
			writeObj(guardId, 0, `<< /Length ${guardBody.length} >>\nstream\n${guardBody}\nendstream`);

			const sigId = nextObjId++;
			const sigBody = 'Q\n' + streamOps;
			const sigBytes = encoder.encode(sigBody);
			writeObj(sigId, 0, `<< /Length ${sigBytes.length} >>\nstream\n${sigBody}endstream`);

			newContentsArrayRaw = `[${guardId} 0 R ${contentRefs.join(' ')} ${sigId} 0 R]`;
		} else {
			const sigId = nextObjId++;
			const sigBytes = encoder.encode(streamOps);
			writeObj(sigId, 0, `<< /Length ${sigBytes.length} >>\nstream\n${streamOps}endstream`);
			newContentsArrayRaw = `${sigId} 0 R`;
		}

		let newPageDictRaw = replaceOrSetDictEntry(pageInfo.dictRaw, pageInfo.dict, '/Contents', newContentsArrayRaw);
		if (pageUsedFont) {
			const mergedResRaw = await attachFontsToResources(pdf, pageInfo, [['RapierSigF1', sigFontId], ...faceEntries]);
			const parsedAgain = parsePdfDict(newPageDictRaw);
			newPageDictRaw = replaceOrSetDictEntry(newPageDictRaw, parsedAgain, '/Resources', mergedResRaw);
		} else if (pageInfo.inheritedResourcesRaw && !pageInfo.dict.has('/Resources')) {
			const parsedAgain = parsePdfDict(newPageDictRaw);
			newPageDictRaw = replaceOrSetDictEntry(newPageDictRaw, parsedAgain, '/Resources', pageInfo.inheritedResourcesRaw);
		}
		writeObj(pageInfo.num, pageInfo.gen, newPageDictRaw);
	}

	const editedWidgets = textItems.filter(t => t.isFormField && t.dirty && Number.isInteger(t.annotObjNum) && t.annotObjNum > 0);
	if (editedWidgets.length) {
		let emptyApId = 0;
		const ensureEmptyAp = () => {
			if (!emptyApId) {
				emptyApId = nextObjId++;
				writeObj(emptyApId, 0, '<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 0 >>\nstream\n\nendstream');
			}
			return emptyApId;
		};
		const writtenAnnots = new Set();
		const writtenParents = new Set();
		for (const item of editedWidgets) {
			if (writtenAnnots.has(item.annotObjNum)) continue;
			const annotObj = await pdf.readObjectRaw(item.annotObjNum);
			if (!annotObj || !annotObj.raw.startsWith('<<')) continue;
			writtenAnnots.add(item.annotObjNum);
			const valLit = encodePdfLiteralString(String(item.text ?? ''));
			const apId = ensureEmptyAp();
			const annotDict = parsePdfDict(annotObj.raw);
			let nextAnnotRaw = replaceOrSetDictEntry(annotObj.raw, annotDict, '/V', valLit);
			nextAnnotRaw = replaceOrSetDictEntry(nextAnnotRaw, parsePdfDict(nextAnnotRaw), '/AP', `<< /N ${apId} 0 R >>`);
			writeObj(item.annotObjNum, annotObj.gen, nextAnnotRaw);
			const parentRef = annotDict.get('/Parent')?.ref;
			if (parentRef && !writtenParents.has(parentRef.num)) {
				const parentObj = await pdf.readObjectRaw(parentRef.num);
				if (parentObj && parentObj.raw.startsWith('<<')) {
					writtenParents.add(parentRef.num);
					const nextParentRaw = replaceOrSetDictEntry(parentObj.raw, parsePdfDict(parentObj.raw), '/V', valLit);
					writeObj(parentRef.num, parentObj.gen, nextParentRaw);
				}
			}
		}
	}

	let finalInfoRef = pdf.infoRef;
	if (hasInfo) {
		let infoDictRaw = '<< /Producer (Rapier) >>';
		let infoNum = 0, infoGen = 0;
		const refMatch = pdf.infoRef ? /^(\d+)\s+(\d+)\s+R$/.exec(pdf.infoRef.trim()) : null;
		if (refMatch) {
			infoNum = Number(refMatch[1]);
			infoGen = Number(refMatch[2]);
			const resolved = await pdf.resolveVal(pdf.infoRef);
			if (resolved && resolved.startsWith('<<')) infoDictRaw = resolved;
		} else {
			if (pdf.infoRef && pdf.infoRef.startsWith('<<')) infoDictRaw = pdf.infoRef;
			infoNum = nextObjId++;
			infoGen = 0;
			finalInfoRef = `${infoNum} 0 R`;
		}
		const setKey = (key, literal) => {
			const parsed = parsePdfDict(infoDictRaw);
			infoDictRaw = replaceOrSetDictEntry(infoDictRaw, parsed, key, literal);
		};
		if (info.title) {
			const parsed = parsePdfDict(infoDictRaw);
			if (!parsed.has('/Title')) setKey('/Title', encodePdfLiteralString(info.title));
		}
		const signedIso = info.signedAt != null
			? (typeof info.signedAt === 'number' ? new Date(info.signedAt).toISOString() : String(info.signedAt))
			: '';
		const pdfDate = signedIso ? formatPdfDate(signedIso) : '';
		if (pdfDate) {
			const parsed = parsePdfDict(infoDictRaw);
			if (!parsed.has('/CreationDate')) setKey('/CreationDate', encodePdfLiteralString(pdfDate));
			setKey('/ModDate', encodePdfLiteralString(pdfDate));
		}
		if (signedIso) {
			setKey('/SigningDate', encodePdfLiteralString(signedIso));
		}
		const docHash = typeof info.documentSha256 === 'string' ? info.documentSha256.trim().toLowerCase() : '';
		if (docHash) {
			setKey('/DocumentSHA256', encodePdfLiteralString(docHash));
		}
		if (signerName) setKey('/SignerName', encodePdfLiteralString(signerName));
		const keywordTokens = ['rapier-signature'];
		if (signedIso) keywordTokens.push('signedAt=' + signedIso);
		if (docHash) keywordTokens.push('sha256=' + docHash);
		if (signerName) keywordTokens.push('signer=' + signerName);
		setKey('/Keywords', encodePdfLiteralString(keywordTokens.join(' ')));
		if (signedBoxes.length) setKey('/RapierSignatures', signatureRows([...rows, ...signedBoxes.map(box => {
			const page = pdf.pages[Number(box.pageIndex ?? 0)], [x0, y0, x1, y1] = page.cropBox || page.mediaBox || [0, 0, 612, 792], margin = box.label ? 54 : 72;
			const [px, py] = makeViewportToPdfMapper(page)(box.x, box.y + box.height * WRITTEN);
			return signatureRow({label: box.label, width: box.svgWidth || box.width, height: box.svgHeight || box.height, strokes: box.strokes, date: signedIso.slice(0, 10), signer: signerName},
				box.id, box.label || '', box, margin, (page.rotate % 180 ? y1 - y0 : x1 - x0) - margin * 2, 'RapierSigF1', rotationTextMatrix(page.rotate, px, py));
		})]));
		writeObj(infoNum, infoGen, infoDictRaw);
	}

	const newXrefOffset = cursor;
	if (!pdf.usesXrefStream) {
		const groups = groupSubsections(updatedEntries);
		let xrefText = 'xref\n';
		for (const grp of groups) {
			xrefText += `${grp.firstId} ${grp.items.length}\n`;
			for (const it of grp.items) {
				xrefText += String(it.offset).padStart(10, '0') + ' ' + String(it.gen).padStart(5, '0') + ' n \n';
			}
		}
		const trailerParts = [
			`/Size ${nextObjId}`,
			`/Root ${pdf.rootRef}`,
			`/Prev ${pdf.latestXrefOffset}`,
		];
		if (finalInfoRef) trailerParts.push(`/Info ${finalInfoRef}`);
		if (pdf.idRaw) trailerParts.push(`/ID ${pdf.idRaw}`);
		xrefText += `trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`;
		pushText(xrefText);
	} else {
		const xrefObjId = nextObjId++;
		const allEntries = [...updatedEntries, {id: xrefObjId, gen: 0, offset: newXrefOffset}];
		const groups = groupSubsections(allEntries);
		const indexNums = [];
		for (const grp of groups) indexNums.push(grp.firstId, grp.items.length);
		const bin = new Uint8Array(allEntries.length * 7);
		let at = 0;
		for (const grp of groups) {
			for (const it of grp.items) {
				bin[at++] = 1;
				bin[at++] = (it.offset >>> 24) & 0xff;
				bin[at++] = (it.offset >>> 16) & 0xff;
				bin[at++] = (it.offset >>> 8) & 0xff;
				bin[at++] = it.offset & 0xff;
				bin[at++] = (it.gen >>> 8) & 0xff;
				bin[at++] = it.gen & 0xff;
			}
		}
		const dictParts = [
			'/Type /XRef',
			`/Size ${nextObjId}`,
			`/Root ${pdf.rootRef}`,
			`/Prev ${pdf.latestXrefOffset}`,
			`/Index [${indexNums.join(' ')}]`,
			'/W [1 4 2]',
			`/Length ${bin.length}`,
		];
		if (finalInfoRef) dictParts.push(`/Info ${finalInfoRef}`);
		if (pdf.idRaw) dictParts.push(`/ID ${pdf.idRaw}`);
		pushText(`${xrefObjId} 0 obj\n<< ${dictParts.join(' ')} >>\nstream\n`);
		pushBytes(bin);
		pushText(`\nendstream\nendobj\nstartxref\n${newXrefOffset}\n%%EOF\n`);
	}

	const total = chunks.reduce((s, c) => s + c.length, 0);
	const out = new Uint8Array(total);
	let pos = 0;
	for (const c of chunks) { out.set(c, pos); pos += c.length; }
	return out;
}


const ATTRS = '(?:\\s+(?:[a-z][\\w:-]*\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'<>]+)|nowrap|reversed|hidden))*\\s*/?>';
const TAG = new RegExp('</?(?:a|abbr|b|cite|code|em|font|i|img|ins|kbd|mark|q|small|span|strong|sub|sup|u|var)' + ATTRS, 'gi');
const PART = new RegExp('</?(?:blockquote|br|caption|center|col|colgroup|dd|div|dl|dt|h[1-6]|li|ol|p|section|table|tbody|td|tfoot|th|thead|tr|ul)' + ATTRS, 'gi');
const RAISED = {0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹'};
const stripTags = text => text.replace(/<!--.*?-->/gs, '')
	.replace(/<sup\b[^>]*>(.*?)<\/sup>/gis, (_, raised) => /^\d+$/.test(raised) ? raised.replace(/\d/g, digit => RAISED[digit]) : '^' + raised)
	.replace(/<\/?(?:s|del|strike)>/gi, '~~').replace(PART, ' ').replace(TAG, '');

const PICTURE = /\ue010(\d+)\ue011/g;
const own = text => text.replace(/[\ue010-\ue017]/g, '\ufffd');
const printed = text => asWritten(text, words => stripTags(words).replace(PICTURE, '').replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, ''));

const cellMarks = (html, open = []) => stripTags(html.replace(/<(\/?)(s|del|strike|b|strong|i|em)(?:\s[^<>]*)?>/gi, (_, end, tag) => {
	const name = tag.toLowerCase();
	if (!end) return open.push(name), lookMark(TAGS[name]);
	const left = endTags(open, name);
	open = left.open;
	return left.ended.map(one => lookMark(TAGS[one], true)).join('');
})).replace(/(?<!~)~~(?=\S)(.+?)(?<=\S)~~(?!~)/gs, '\ue012$1\ue013').replace(/&#?\w+;/g, entity => own(decodeEntities(entity)));
const cellRuns = (line, head, open) => {
	const runs = [];
	for (const text of line.split(/([\ue012-\ue017])/).filter(Boolean)) {
		const mark = text.charCodeAt(0) - FIRST_MARK, look = LOOKS[mark >> 1];
		if (look) open[look] = Math.max(0, (open[look] || 0) + (mark % 2 ? -1 : 1));
		else runs.push({text, bold: head || open.bold > 0, italic: open.italic > 0, strike: open.strike > 0});
	}
	return runs;
};

function stripInlineMd(text) {
	const kept = [], keep = value => '\ue000' + (kept.push(value) - 1) + '\ue001';
	const plain = stripTags(String(text ?? '')
		.replace(/(?<![\\`])(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_, _marks, code) => keep(code))
		.replace(/\\([!-/:-@[-`{-~])/g, (_, mark) => keep(mark))
		.replace(/<((?:https?|mailto):[^<>\s]+)>/gi, '$1'))
		.replace(PICTURE, '')
		.replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, '')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/(\*{1,3})(?=[^\s*])([^*]+?)\1/g, '$2')
		.replace(/(\*{1,2})(?=[^\s*])([^*]+?)\1/g, '$2')
		.replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=[^\s_])([^_]*[^\s_])\1(?![\p{L}\p{N}_])/gu, '$2');
	return decodeEntities(plain).replace(/\ue000(\d+)\ue001/g, (whole, at) => kept[at] ?? whole);
}

function htmlTableRows(html) {
	let source = html, inner;
	while ((inner = /<table\b(?:(?!<table\b).)*?<\/table>/is.exec(source)) && inner[0].length < source.trim().length)
		source = source.replace(inner[0], () => '<br>' + inner[0].replace(/<\/(?:p|tr)>/gi, '<br>').replace(/<\/t[dh]>/gi, ' ').replace(/<\/?(?:table|tbody|thead|tfoot|tr|td|th)\b[^>]*>/gi, ''));
	const taken = new Map(), rows = [...source.matchAll(/<tr\b[^>]*>(.*?)(?=<\/tr>|<tr\b|<\/table>|$)/gis)].map(([, row], at) => {
		let col = 0;
		return [...row.matchAll(/<t([dh])\b([^>]*)>(.*?)(?=<\/t[dh]>|<t[dh]\b|<\/tr>|$)/gis)].map(([, kind, attrs, body]) => {
			const count = name => Math.max(1, Math.min(100, Number(new RegExp('\\b' + name + '="?(\\d+)', 'i').exec(attrs)?.[1]) || 1)), span = count('colspan');
			while (taken.get(col) > at) col++;
			const cell = {col, span, head: kind.toLowerCase() === 'h', text: cellMarks(body.replace(/\s+/g, ' ').replace(/<br\s*\/?>|<\/(?:p|li|div|h[1-6])>/gi, '\n')).trim()};
			for (let c = col; c < col + span; c++) taken.set(c, at + count('rowspan'));
			col += span;
			return cell;
		});
	});
	const title = /<caption\b[^>]*>(.*?)<\/caption>/is.exec(source);
	if (title) rows.unshift([{col: 0, span: Math.max(1, ...rows.flat().map(cell => cell.col + cell.span)), head: false, text: cellMarks(title[1]).replace(/\s+/g, ' ').trim()}]);
	const bare = text => text.replace(/[\s\ue012-\ue017]+/g, '');
	return bare(rows.flat().map(cell => cell.text).join('')) === bare(cellMarks(html)) ? rows : null;
}

const NAME_SIZE = 8, NAME_LEAD = 10;

export async function renderMarkdownBasePdf(markdown, boxOverrides = null, {title = '', signerName = '', signerLanguage = ''} = {}) {
	const pageW = 612, pageH = 792;
	const marginX = 54, marginTop = 56, marginBottom = 56;
	const contentW = pageW - marginX * 2;
	const entries = findMarkdownSignatureBoxes(markdown);
	const overrideById = new Map((boxOverrides || []).map(b => [b.id, b]));
	const byId = new Map(entries.map(e => [e.id, e]));
	const byAsset = new Map(entries.filter(e => e.assetLabel).map(e => [e.assetLabel.toUpperCase(), e]));
	const placedIds = new Set();

	const lines = lookLines(numberNotes(own(drawnMarkdown(markdown)).split(/\r?\n/), number => '\\[' + number + '\\]'));
	const sources = pictureSources(markdown), drawn = [], read = new Map();
	let pictures = false;
	for (let i = 0; i < lines.length; i++) {
		const code = codeFence(lines, i);
		if (code) { i = code.end; continue; }
		if (!/!\[|<img\b/i.test(lines[i])) continue;
		let line = '';
		for (const part of splitPictures(lines[i], sources)) {
			if (typeof part === 'string' || byAsset.has(part.label)) { line += part.raw ?? part; continue; }
			if (part.kept && !read.has(part.url)) read.set(part.url, await readPicture(part.url));
			const image = read.get(part.url);
			if (image) line += '\ue010' + (drawn.push({...part, image}) - 1) + '\ue011';
			else { pictures = true; line += ' ' + pictureName(part).replace(/[!-/:-@[-`{-~]/g, /<img/i.test(part.raw) ? char => '&#' + char.charCodeAt(0) + ';' : '\\$&') + ' '; }
		}
		lines[i] = line;
	}
	const written = lines.filter(line => !/data:image\//.test(line)).flatMap(line => {
		const words = line.replace(PICTURE, '').replace(/[\ue012-\ue017]/g, '');
		return [words, own(stripInlineMd(words))].flatMap(text => [text, ...(/^\s*#{1,6}\s|\||\ue014|<th\b|<(?:b|strong)\b/.test(line) ? [{text, bold: true}] : [])]);
	});
	const letters = await lettersFor([...written,
		signerName ? signedBy(signerName, signerLanguage) : '', ...entries.flatMap(entry => [String(overrideById.get(entry.id)?.label ?? entry.box.label ?? ''), ' \u00b7 ' + (entry.box.signer || '') + NOT_CONFIRMED])]);
	const wrap = (text, size, width, bold = false) => {
		const lines = letters.wrapRuns(inlineRuns(printed(text).trim().replace(/\s+/g, ' ')).map(run => ({...run, bold: bold || Boolean(run.bold)})), size, width);
		return lines.length ? lines : [[]];
	};
	const lineOp = (size, x, pdfY, runs) => {
		let out = '', part = '', at = runs.rtl ? x + runs.room - runs.reduce((sum, run) => sum + letters.width(run.text, size, run.bold, run.code), 0) : x;
		const close = () => { if (part) out += `BT 0 0 0 rg ${part}ET\n`; part = ''; };
		for (const run of runs) {
			const wide = letters.width(run.text, size, run.bold, run.code), y = fmtNum(pdfY + size * 0.27);
			if (run.strike) close();
			part += `${run.italic ? `1 0 0.2126 1 ${fmtNum(at)} ${fmtNum(pdfY)} Tm` : part ? `1 0 0 1 ${fmtNum(at)} ${fmtNum(pdfY)} Tm` : `${fmtNum(at)} ${fmtNum(pdfY)} Td`} ${letters.show(run.text, size, run.code ? 'F3' : run.bold ? 'F2' : 'F1', {bold: run.bold, mono: run.code, placed: run.placed})}`;
			if (run.strike) { out += '/RapierStruck BMC\n'; close(); out += `q ${fmtNum(size * 0.06)} w ${fmtNum(at)} ${y} m ${fmtNum(at + wide)} ${y} l S Q\nEMC\n`; }
			at += wide;
		}
		close();
		return out;
	};
	const textOp = (font, size, x, pdfY, text) => `BT 0 0 0 rg ${fmtNum(x)} ${fmtNum(pdfY)} Td ${letters.show(text, size, font, {bold: font === 'F2', mono: font === 'F3'})}ET\n`;

	const pageStreams = [''];
	let pageIndex = 0;
	let cursorY = marginTop;
	let inferredTitle = String(title || '').trim();
	const placements = [];

	const ensureSpace = neededPt => {
		if (cursorY + neededPt > pageH - marginBottom && cursorY > marginTop + 4) {
			pageStreams.push('');
			pageIndex++;
			cursorY = marginTop;
		}
	};
	const emit = ops => { pageStreams[pageIndex] += ops; };
	const placed = (text, room, tallest) => [...String(text).matchAll(PICTURE)].map(([, at]) => drawn[at]).filter(Boolean).map(({image, width, px, x, align}) => {
		let w = Math.min(room, width ? room * width / 100 : (px || image.shown) * 0.75), h = w * image.height / image.width;
		if (h > tallest) { w *= tallest / h; h = tallest; }
		return {image, w, h, left: x ? Math.min(room - w, room * x / 100) : align === 'center' ? (room - w) / 2 : align === 'right' ? room - w : 0};
	});
	const drawImage = ({image, w, h, left}, x, top) => emit(`q ${fmtNum(w)} 0 0 ${fmtNum(h)} ${fmtNum(x + left)} ${fmtNum(pageH - top - h)} cm /P${images.indexOf(image) + 1 || images.push(image)} Do Q\n`);
	const images = [], tall = pageH - marginTop - marginBottom - 12;
	const drawPictures = (text, x = marginX, room = contentW) => {
		for (const picture of placed(text, room, tall)) { ensureSpace(picture.h + 10); drawImage(picture, x, cursorY + 5); cursorY += picture.h + 10; }
	};
	const cellPictures = cells => {
		const columns = cells.map(({text, x, room}) => ({x, list: placed(text, room, tall / 2)})), most = Math.max(0, ...columns.map(({list}) => list.length));
		return Array.from({length: most}, (_, at) => ({columns, at, height: Math.max(...columns.map(({list}) => list[at]?.h || 0)) + 8}));
	};
	const drawCellPictures = cells => {
		for (const {columns, at, height} of cellPictures(cells)) {
			ensureSpace(height);
			for (const {x, list} of columns) if (list[at]) drawImage(list[at], x, cursorY + 2);
			cursorY += height;
		}
	};
	const drawRow = (cells, pictured = []) => {
		const count = Math.max(1, ...cells.map(cell => cell.lines.length)), height = 20 + (count - 1) * 12, first = cellPictures(pictured)[0]?.height || 0;
		if (height <= pageH - marginTop - marginBottom) ensureSpace(height + first <= tall ? height + first : height);
		cursorY += 2;
		for (let at = 0; at < count; at++) {
			ensureSpace(14);
			cursorY += 12;
			for (const cell of cells) if (cell.lines[at]) emit(lineOp(9.5, cell.x, pageH - cursorY, cell.lines[at]));
		}
		cursorY += 6;
		drawCellPictures(pictured);
	};
	const drawRule = y => emit(`q 0.75 G 0.5 w ${fmtNum(marginX)} ${fmtNum(pageH - y)} m ${fmtNum(marginX + contentW)} ${fmtNum(pageH - y)} l S Q\n`);
	let plainTo = -1;

	const ink = strokes => JSON.stringify(normalizeSignatureStrokes(strokes));
	const signedBefore = entry => entry.box.signed && (!overrideById.get(entry.id)?.strokes?.length || ink(overrideById.get(entry.id).strokes) === ink(entry.box.strokes));
	const signedRows = [];
	const drawInk = ({id, box}, x, y, width, height, line = '') => {
		const paths = box.strokes?.length ? box.strokes.map(signingPenPath) : box.paths || [];
		signedRows.push(signatureRow(box, id, line, {x, width}, marginX, contentW, 'F1', rotationTextMatrix(0, x, pageH - y - height * WRITTEN)));
		emit(signatureMark(id) + ' BMC\n');
		for (const d of paths) if (d) emit(`q 0 0 0 rg ${svgPathToPdfOperators(d, (sx, sy) => [x + sx * width / Math.max(1, box.width), pageH - (y + sy * height / Math.max(1, box.height))])}f Q\n`);
		emit('EMC\n');
	};

	const placeSignatureSlot = (entry, {xPt = null, wPt = null} = {}) => {
		if (!entry || placedIds.has(entry.id)) return;
		placedIds.add(entry.id);
		const ov = overrideById.get(entry.id);
		const widthPct = ov?.widthPct ?? entry.layoutProps?.width ?? 60;
		const offsetPct = ov?.offsetPct ?? entry.layoutProps?.x ?? 0;
		const boxW = wPt ?? Math.round(Math.max(140, Math.min(contentW, (contentW * widthPct) / 100)));
		const boxX = xPt ?? Math.round(marginX + Math.min(contentW - boxW, (contentW * offsetPct) / 100));
		const svgW = Number(ov?.viewW || ov?.svgWidth || entry.box.width || 320);
		const svgH = Number(ov?.viewH || ov?.svgHeight || entry.box.height || 110);
		const boxH = Math.round(Math.max(44, Math.min(110, boxW * (svgH / Math.max(80, svgW)) * 0.72)));
		const signed = signedBefore(entry);
		const label = [String(ov?.label ?? entry.box.label ?? '').trim(), signed && entry.box.signer, signed && entry.box.unconfirmed && NOT_CONFIRMED].filter(Boolean).join(' \u00b7 ');
		const nameOffset = label ? 15 : 1;
		const nameLines = signed ? 0 : signerName ? Math.max(1, Math.ceil(letters.width(signedBy(signerName, signerLanguage), NAME_SIZE) / (Math.max(boxW, 180) - 24))) : 1;
		const totalNeed = boxH + Math.max(label ? 18 : 10, nameLines ? nameOffset + 4 + nameLines * NAME_LEAD : 0);
		ensureSpace(totalNeed);
		cursorY += 4;
		const topY = cursorY;
		const lineViewportY = topY + Math.round(boxH * WRITTEN);
		const linePdfY = pageH - lineViewportY;
		emit(`q 0.55 G 0.75 w ${fmtNum(boxX)} ${fmtNum(linePdfY)} m ${fmtNum(boxX + boxW)} ${fmtNum(linePdfY)} l S Q\n`);
		if (label) {
			const captionPdfY = pageH - (topY + boxH + 10);
			emit(`q 0.35 0.35 0.35 rg BT ${fmtNum(boxX)} ${fmtNum(captionPdfY)} Td ${letters.show(label, 8.5, 'F1')}ET Q\n`);
		}
		if (signed) drawInk(entry, boxX, topY, boxW, boxH, label);
		else placements.push({
			id: entry.id,
			label,
			pageIndex,
			x: boxX,
			y: topY,
			nameOffset,
			width: boxW,
			height: boxH,
			svgWidth: svgW,
			svgHeight: svgH,
		});
		cursorY = topY + totalNeed;
	};

	let within = [];
	for (let i = 0; i < lines.length; i++) {
		const rawLine = lines[i];
		const trimmed = rawLine.trim();
		if (!trimmed) {
			cursorY += 5;
			continue;
		}
		if (!/^\s/.test(rawLine)) within = [];
		if (/^\[[^\]]+\]:\s*(?:<[^>]*>|[a-z][a-z0-9+.-]*:\S*|[#./]\S*|\S+\.\S+)(?:\s+["'(].*)?$/i.test(trimmed)) continue;

		const blockMatch = /^<!--\s*rapier-block:([A-Za-z0-9_-]+)\s+rapier-signature\s*-->$/.exec(trimmed);
		if (blockMatch) {
			while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
			if (i + 1 < lines.length && /^!\[/.test(lines[i + 1].trim())) i++;
			placeSignatureSlot(byId.get(blockMatch[1]));
			continue;
		}
		const imgMatch = /^!\[[^\]]*\]\[([^\]]+)\](?:\s*<!--md-layout:v1[^>]*-->)?$/.exec(trimmed);
		if (imgMatch) {
			const entry = byAsset.get(imgMatch[1].trim().toUpperCase());
			if (entry) { placeSignatureSlot(entry); continue; }
		}
		const fenceOpen = /^(`{3,}|~{3,})[ \t]*rapier-signature\b([^\r\n]*)/.exec(trimmed);
		if (fenceOpen) {
			const idAttr = /\bid=([A-Za-z0-9_-]+)/.exec(fenceOpen[2])?.[1] || '';
			const bodyLines = [];
			for (i++; i < lines.length && !lines[i].trim().startsWith(fenceOpen[1]); i++) bodyLines.push(lines[i]);
			if (i + 1 < lines.length && /^<!--md-layout:v1/.test(lines[i + 1].trim())) i++;
			let id = idAttr;
			if (!id) { try { id = JSON.parse(bodyLines.join('\n')).id || ''; } catch (_) {} }
			const entry = byId.get(id) || entries.find(e => !placedIds.has(e.id));
			placeSignatureSlot(entry);
			continue;
		}
		const code = codeFence(lines, i);
		if (code) {
			for (i++; i < code.end + !code.closed; i++) {
				for (const part of letters.wrap(lines[i], 9.5, contentW - 8, {mono: true})) {
					ensureSpace(14);
					cursorY += 12;
					emit(textOp('F3', 9.5, marginX + 8, pageH - cursorY, part));
				}
			}
			i = code.end;
			cursorY += 4;
			continue;
		}
		if (trimmed.startsWith('<!--')) {
			let end = i;
			while (end < lines.length && !lines[end].includes('-->')) end++;
			if (end < lines.length && /-->\s*$/.test(lines[end])) { i = end; continue; }
		}
		if (/^<table\b/i.test(trimmed) && i > plainTo) {
			let html = '', end = i, open = 1;
			for (; end < lines.length && open > 0; end++) {
				html += lines[end] + '\n';
				open = (html.match(/<table\b/gi) || []).length - (html.match(/<\/table>/gi) || []).length;
			}
			const close = html.toLowerCase().lastIndexOf('</table>') + 8, rows = open > 0 ? null : htmlTableRows(html.slice(0, close));
			if (rows) {
				const columns = Math.max(1, ...rows.flat().map(cell => cell.col + cell.span)), colW = contentW / columns, right = isRightToLeft(rows.flat().map(cell => cell.text).join(' '));
				const colX = ({col, span}) => marginX + (right ? columns - col - span : col) * colW + 4;
				cursorY += 2;
				for (const row of rows) {
					drawRow(row.map((cell, _, __, open = {}) => ({x: colX(cell), lines: cell.text.replace(PICTURE, '').split('\n').flatMap(line => letters.wrapRuns(cellRuns(line.trim().replace(/\s+/g, ' '), cell.head, open), 9.5, colW * cell.span - 8))})),
						row.map(cell => ({text: cell.text, x: colX(cell), room: colW * cell.span - 8})));
					drawRule(cursorY);
				}
				cursorY += 4;
				const after = html.slice(close).trim();
				i = end - 1;
				if (after) lines[i--] = after;
				continue;
			}
			plainTo = open > 0 ? i : end - 1;
		}
		if (/^(?:-{3,}|\*{3,})$/.test(trimmed)) {
			ensureSpace(12);
			cursorY += 6;
			drawRule(cursorY);
			cursorY += 6;
			continue;
		}
		const h = /^(#{1,6})\s+(.+)$/.exec(trimmed);
		if (h) {
			const level = h[1].length;
			const size = level === 1 ? 19 : level === 2 ? 14.5 : 12;
			const lead = size * 1.32;
			if (!inferredTitle && level === 1) inferredTitle = plainInline(printed(h[2]));
			const wrapped = wrap(h[2], size, contentW, true);
			ensureSpace(wrapped.length * lead + 8);
			cursorY += level === 1 ? 4 : 8;
			for (const wLine of wrapped) {
				cursorY += size;
				emit(lineOp(size, marginX, pageH - cursorY, wLine));
				cursorY += lead - size;
			}
			cursorY += 3;
			drawPictures(h[2]);
			continue;
		}
		if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
			const splitCells = row => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
			const headers = splitCells(rawLine);
			const cols = Math.max(1, headers.length);
			const colW = contentW / cols, right = isRightToLeft(headers.map(cell => stripInlineMd(cell)).join(' ')), colX = c => marginX + (right ? cols - 1 - c : c) * colW + 4;
			const pictured = row => row.map((text, c) => ({text, x: colX(c), room: colW - 8}));
			drawRow(headers.map((cell, c) => ({x: colX(c), lines: wrap(cell, 9.5, colW - 8, true)})), pictured(headers));
			drawRule(cursorY - 2);
			cursorY += 2;
			i += 2;
			for (; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
				const cells = splitCells(lines[i]);
				let rowHeight = 20;
				const rowEntries = cells.map(cell => {
					const m = /^!\[[^\]]*\]\[([^\]]+)\]$/.exec(cell);
					return m ? byAsset.get(m[1].trim().toUpperCase()) : null;
				});
				const cellLines = cells.map((cell, c) => rowEntries[c] ? [] : wrap(cell, 9.5, colW - 8));
				if (!rowEntries.some(Boolean)) {
					drawRow(cellLines.map((cell, c) => ({x: colX(c), lines: cell})), pictured(cells));
					continue;
				}
				rowHeight += (Math.max(1, ...cellLines.map(cell => cell.length)) - 1) * 12;
				if (rowHeight > pageH - marginTop - marginBottom - 6) {
					drawRow(cellLines.map((cell, c) => ({x: colX(c), lines: cell})));
					cellLines.fill([]);
					rowHeight = 0;
				}
				rowHeight = Math.max(rowHeight, 70);
				ensureSpace(rowHeight + 6);
				const rowTop = cursorY;
				for (let c = 0; c < cells.length; c++) {
					const cellEntry = rowEntries[c];
					if (cellEntry && !placedIds.has(cellEntry.id)) {
						placedIds.add(cellEntry.id);
						const boxX = Math.round(colX(c));
						const boxW = Math.round(colW - 8);
						const boxH = 44;
						const linePdfY = pageH - (rowTop + 36);
						emit(`q 0.55 G 0.75 w ${fmtNum(boxX)} ${fmtNum(linePdfY)} m ${fmtNum(boxX + boxW)} ${fmtNum(linePdfY)} l S Q\n`);
						if (signedBefore(cellEntry)) drawInk(cellEntry, boxX, rowTop + 4, boxW, boxH);
						else placements.push({
							id: cellEntry.id,
							label: cellEntry.box.label || '',
							pageIndex,
							x: boxX,
							y: rowTop + 4,
							width: boxW,
							height: boxH,
							svgWidth: cellEntry.box.width || 320,
							svgHeight: cellEntry.box.height || 110,
						});
					} else {
						cellLines[c].forEach((line, row) => emit(lineOp(9.5, colX(c), pageH - (rowTop + 14) - row * 12, line)));
					}
				}
				cursorY = rowTop + rowHeight;
				drawCellPictures(pictured(cells));
			}
			i--;
			cursorY += 4;
			continue;
		}
		if (/^(?:[-*+]|\d+\.)\s+/.test(trimmed)) {
			const markerMatch = /^([-*+]|\d+\.)\s+(.*)$/.exec(trimmed);
			const bullet = /^\d+\./.test(markerMatch[1]) ? markerMatch[1] : '-';
			const lead = /^\s*/.exec(rawLine)[0].replaceAll('\t', '    ').length;
			within = [...within.filter(outer => outer < lead), lead];
			const itemX = marginX + 18 * (Math.min(within.length, 6) - 1), itemW = contentW - (itemX - marginX) - 18;
			const wrapped = wrap(markerMatch[2], 10.5, itemW);
			for (let wIdx = 0; wIdx < wrapped.length; wIdx++) {
				ensureSpace(15);
				cursorY += 11;
				const right = wrapped[wIdx].rtl;
				if (wIdx === 0) emit(textOp('F1', 10.5, right ? marginX + itemW + 16 - letters.width(bullet, 10.5) : itemX + 2, pageH - cursorY, right ? bullet.replace(/^(\d+)\.$/, '.$1') : bullet));
				emit(lineOp(10.5, right ? marginX : itemX + 18, pageH - cursorY, wrapped[wIdx]));
				cursorY += 3.5;
			}
			drawPictures(markerMatch[2], itemX + 18, itemW);
			continue;
		}
		if (/^<!--md-layout:v1/.test(trimmed)) continue;

		const wrapped = wrap(trimmed.replace(/^(?:>\s?)+/, ''), 10.5, contentW);
		if (!wrapped.join('')) { drawPictures(trimmed); continue; }
		for (const wLine of wrapped) {
			ensureSpace(15);
			cursorY += 11;
			emit(lineOp(10.5, marginX, pageH - cursorY, wLine));
			cursorY += 3.5;
		}
		cursorY += 2;
		drawPictures(trimmed);
	}

	for (const entry of entries) {
		if (!placedIds.has(entry.id)) placeSignatureSlot(entry);
	}

	const objs = [];
	const pageObjNums = [];
	let nextNum = 6;
	const faces = await letters.write({
		add(body) { objs.push({num: nextNum, body}); return nextNum++; },
		async stream(dictionary, data) { const num = nextNum++; objs.push({num, body: await pdfStreamBody(dictionary, data)}); return num; },
	});
	const add = (dictionary, bytes) => {
		const head = encoder.encode(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`), body = new Uint8Array(head.length + bytes.length + 10);
		body.set(head); body.set(bytes, head.length); body.set(encoder.encode('\nendstream'), head.length + bytes.length);
		objs.push({num: nextNum, body});
		return nextNum++;
	};
	const imageNames = [];
	for (const [at, {width, height, jpeg, gray, rgb, alpha}] of images.entries()) {
		const size = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8`;
		const mask = alpha ? ` /SMask ${add(size + ' /ColorSpace /DeviceGray /Filter /FlateDecode', await deflateBytes(alpha))} 0 R` : '';
		imageNames.push(`/P${at + 1} ${add(size + ` /ColorSpace /${gray ? 'DeviceGray' : 'DeviceRGB'}${mask} /Filter /${jpeg ? 'DCTDecode' : 'FlateDecode'}`, jpeg || await deflateBytes(rgb))} 0 R`);
	}
	const faceNames = faces.map(([tag, id]) => ` /${tag} ${id} 0 R`).join('');
	for (let p = 0; p < pageStreams.length; p++) {
		const pageNum = nextNum++;
		const contentNum = nextNum++;
		pageObjNums.push(pageNum);
		const streamBytes = encoder.encode(pageStreams[p]);
		objs.push({
			num: pageNum,
			body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R${faceNames} >>${imageNames.length ? ` /XObject << ${imageNames.join(' ')} >>` : ''} >> /Contents ${contentNum} 0 R >>`,
		});
		objs.push({
			num: contentNum,
			body: `<< /Length ${streamBytes.length} >>\nstream\n${pageStreams[p]}endstream`,
		});
	}
	const infoNum = nextNum++;
	const infoEntries = ['/Producer (Rapier)', ...signedRows.length ? ['/RapierSignatures ' + signatureRows(signedRows)] : []];
	if (inferredTitle) infoEntries.push('/Title ' + encodePdfLiteralString(inferredTitle));
	objs.push({num: infoNum, body: `<< ${infoEntries.join(' ')} >>`});

	const orderedObjs = [
		{num: 1, body: '<< /Type /Catalog /Pages 2 0 R >>'},
		{num: 2, body: `<< /Type /Pages /Kids [${pageObjNums.map(n => n + ' 0 R').join(' ')}] /Count ${pageObjNums.length} >>`},
		{num: 3, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'},
		{num: 4, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'},
		{num: 5, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'},
		...objs,
	];

	const header = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
	const parts = [header];
	let byteLen = header.length;
	const offsets = [0];
	for (const obj of orderedObjs) {
		offsets[obj.num] = byteLen;
		for (const chunk of [encoder.encode(`${obj.num} 0 obj\n`), typeof obj.body === 'string' ? encoder.encode(obj.body) : obj.body, encoder.encode('\nendobj\n')]) {
			parts.push(chunk);
			byteLen += chunk.length;
		}
	}
	const xrefOffset = byteLen;
	let xref = `xref\n0 ${nextNum}\n0000000000 65535 f \n`;
	for (let i = 1; i < nextNum; i++) {
		xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
	}
	xref += `trailer\n<< /Size ${nextNum} /Root 1 0 R /Info ${infoNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	const tailBytes = encoder.encode(xref);
	parts.push(tailBytes);
	byteLen += tailBytes.length;

	const pdfBytes = new Uint8Array(byteLen);
	let pos = 0;
	for (const c of parts) { pdfBytes.set(c, pos); pos += c.length; }
	return {pdfBytes, placements, title: inferredTitle, boxed: letters.boxed(), pictures};
}

export async function buildSignedMarkdownPdf({markdown, boxes, signedAt, documentSha256, title = '', signerName = '', signerLanguage = ''}) {
	const base = await renderMarkdownBasePdf(markdown, boxes, {title, signerName, signerLanguage});
	const strokesById = new Map();
	for (const b of boxes || []) {
		if (b && b.id && Array.isArray(b.strokes) && b.strokes.length) {
			strokesById.set(b.id, b);
		}
	}
	const signedPlacements = base.placements.map((slot, idx) => {
		const match = strokesById.get(slot.id) || (boxes?.[idx]?.id ? null : boxes?.[idx]);
		return {
			...slot,
			...(match?.viewW ? {svgWidth: match.viewW} : {}),
			...(match?.viewH ? {svgHeight: match.viewH} : {}),
			...(match?.svgWidth ? {svgWidth: match.svgWidth} : {}),
			...(match?.svgHeight ? {svgHeight: match.svgHeight} : {}),
			strokes: Array.isArray(match?.strokes) ? match.strokes : [],
		};
	});
	return writeSignedPdf(base.pdfBytes, signedPlacements, {
		signedAt,
		documentSha256,
		title: base.title,
		signerName,
		signerLanguage,
	});
}
