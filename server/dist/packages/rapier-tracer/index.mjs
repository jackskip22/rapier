// SPDX-License-Identifier: MIT

export const TRACE_MODES = Object.freeze([
	'high', 'medium', 'low',
	'auto', 'auto:small',
	'photo', 'photo:small',
	'logo', 'logo:small',
	'text', 'text:small',
	'ink', 'ink:small',
	'sketch', 'sketch:small',
]);

function traceKernel(rgba, width, height, rawOptions = {}, onProgress = null) {
	const origW = width | 0, origH = height | 0, origTotal = origW * origH;
	if (!(origW > 0 && origH > 0) || !rgba || rgba.length < origTotal * 4) {
		throw new Error('Invalid image buffer for SVG trace.');
	}
	const includeShapes = rawOptions.shapes !== false;
	const mode = typeof rawOptions.mode === 'string' ? rawOptions.mode : 'color';
	let detailLevel = 1;
	if (rawOptions.detail === 'low') detailLevel = 0;
	else if (rawOptions.detail === 'medium') detailLevel = 0.5;
	else if (rawOptions.detail === 'high' || rawOptions.detail == null) detailLevel = 1;
	else if (typeof rawOptions.detail === 'number' && Number.isFinite(rawOptions.detail)) {
		const n = rawOptions.detail;
		detailLevel = n >= 1 && n <= 5 ? (n - 1) / 4 : n > 5 ? Math.min(1, n / 100) : Math.max(0, Math.min(1, n));
	}
	const lerp = (a, b, t) => a + (b - a) * t;
	const detailName = (!rawOptions.mode || ['color', 'line-art', 'bw', 'coloring', 'poster', 'silhouette'].includes(rawOptions.mode))
		? (detailLevel <= 0.25 ? 'low' : detailLevel < 0.75 ? 'medium' : 'high')
		: 'high';
	const TRACE_KINDS = {
		photo: {
			full: {tolerance: 0.8, speck: 16},
			small: {maxAutoColors: 17, mergeDe: 0.026, speck: 28, highContrastSpeck: 24, tolerance: 1.05, bilateralPasses: 1, sigmaR: 0.042, minGradArea: 150, crackFree: true, maxSide: 920},
		},
		logo: {
			full: {tolerance: 0.24, speck: 16, mergeDe: 0.042, maxAutoColors: 12},
			small: {tolerance: 0.75, speck: 12, highContrastSpeck: 6, mergeDe: 0.042, maxAutoColors: 12},
		},
		text: {
			full: {tolerance: 0.24, speck: 16, mergeDe: 0.042, maxAutoColors: 12},
			small: {tolerance: 0.45, speck: 6, highContrastSpeck: 2, mergeDe: 0.042, maxAutoColors: 12},
		},
		ink: {
			full: {tolerance: 0.24, speck: 2, inkMode: 'ink'},
			small: {tolerance: 0.65, speck: 10, inkMode: 'ink', crackFree: true},
		},
		sketch: {
			full: {tolerance: 0.28, speck: 3, inkMode: 'sketch'},
			small: {tolerance: 0.72, speck: 12, inkMode: 'sketch', crackFree: true},
		},
	};

	function classifyPicture(buf, cw, ch) {
		const cTotal = cw * ch;
		const seen = new Int32Array(4096);
		const lumHist = new Int32Array(256);
		const chromaHist = new Int32Array(256);
		let counted = 0, edges = 0, texture = 0, pairs = 0, sameH = 0, pairsH = 0;
		const lumAt = p => buf[p * 4] * 0.299 + buf[p * 4 + 1] * 0.587 + buf[p * 4 + 2] * 0.114;
		for (let p = 0; p < cTotal; p++) {
			const o = p * 4;
			if (buf[o + 3] < 96) continue;
			counted++;
			const r = buf[o], g = buf[o + 1], b = buf[o + 2];
			seen[((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)]++;
			const lv = lumAt(p);
			lumHist[Math.max(0, Math.min(255, lv | 0))]++;
			const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
			const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
			chromaHist[mx - mn]++;
			const x = p % cw;
			if (x > 0 && buf[o - 1] >= 96) {
				pairsH++;
				if (r === buf[o - 4] && g === buf[o - 3] && b === buf[o - 2]) sameH++;
			}
			if (x + 1 < cw && buf[o + 7] >= 96) {
				pairs++;
				const d = Math.abs(lv - lumAt(p + 1));
				if (d > 24) edges++; else if (d > 3) texture++;
			}
			if (p + cw < cTotal && buf[(p + cw) * 4 + 3] >= 96) {
				pairs++;
				const d = Math.abs(lv - lumAt(p + cw));
				if (d > 24) edges++; else if (d > 3) texture++;
			}
		}
		if (!counted || !pairs) return 'logo';

		const quantileFromHist = (hist, q) => {
			const target = Math.floor(counted * q);
			let acc = 0;
			for (let i = 0; i < 256; i++) {
				acc += hist[i];
				if (acc > target) return i;
			}
			return 255;
		};
		const p98ChromaDiff = quantileFromHist(chromaHist, 0.98);
		const flatH = pairsH > 0 ? sameH / pairsH : 0;
		if (counted === cTotal && p98ChromaDiff <= 18 && flatH < 0.92 && texture / pairs >= 0.004) {
			const p02L = quantileFromHist(lumHist, 0.02);
			const p90L = quantileFromHist(lumHist, 0.90);
			const p98L = quantileFromHist(lumHist, 0.98);
			if (p90L >= 185 && p98L - p02L >= 60) {
				const paperFloor = Math.max(0, p90L - 24);
				let paperCnt = 0;
				for (let i = paperFloor; i < 256; i++) paperCnt += lumHist[i];
				if (paperCnt / counted >= 0.55) {
					const coreCut = Math.max(0, p90L - 105), softHi = Math.max(0, p90L - 18), softLo = Math.max(0, p90L - 85);
					let softCnt = 0, freeSoftCnt = 0;
					const stepY = Math.max(1, Math.floor(ch / 256)), stepX = Math.max(1, Math.floor(cw / 256));
					for (let y = 2; y < ch - 2; y += stepY) {
						for (let x = 2; x < cw - 2; x += stepX) {
							const p = y * cw + x, lv = lumAt(p);
							if (lv >= softLo && lv < softHi) {
								softCnt++;
								let nearCore = false;
								for (let dy = -2; dy <= 2 && !nearCore; dy++) {
									const row = (y + dy) * cw;
									for (let dx = -2; dx <= 2; dx++) {
										if (lumAt(row + x + dx) < coreCut) { nearCore = true; break; }
									}
								}
								if (!nearCore) freeSoftCnt++;
							}
						}
					}
					const strokeCnt = counted - paperCnt;
					let softHistCnt = 0;
					for (let i = softLo; i < softHi; i++) softHistCnt += lumHist[i];
					const sketchy = softCnt > 0 && softHistCnt / Math.max(1, strokeCnt) >= 0.36 && freeSoftCnt / softCnt >= 0.25;
					if (sketchy && p02L <= 100 && texture / pairs < 0.15) return 'sketch';
				}
			}
		}

		const top8Arr = new Int32Array(8);
		for (let i = 0; i < 4096; i++) {
			const v = seen[i];
			if (v <= top8Arr[7]) continue;
			let pos = 7;
			while (pos > 0 && v > top8Arr[pos - 1]) { top8Arr[pos] = top8Arr[pos - 1]; pos--; }
			top8Arr[pos] = v;
		}
		let top8Sum = 0;
		for (let i = 0; i < 8; i++) top8Sum += top8Arr[i];
		const top8 = top8Sum / counted;
		if (texture / pairs >= 0.10 && top8 < 0.7) return 'photo';
		return edges / pairs >= 0.025 ? 'text' : 'logo';
	}

	const modeKnob = rawOptions.mode === 'auto' || (rawOptions.mode && TRACE_KINDS[rawOptions.mode]) ? rawOptions.mode : null;
	const modeKind = modeKnob === 'auto' ? classifyPicture(rgba, origW, origH) : modeKnob;
	const modeSize = rawOptions.size === 'small' ? 'small' : 'full';
	const subpixelMdl = ['color', 'line-art', 'bw', 'coloring', 'poster', 'silhouette'].includes(rawOptions.mode) || typeof rawOptions.detail === 'number';
	const modeTune = modeKind ? TRACE_KINDS[modeKind][modeSize] : null;
	const baseCfg = subpixelMdl
		? (detailName === 'low' && rawOptions.detail === 'low'
			? {maxAutoColors: 10, mergeDe: 0.042, speck: 16, tolerance: 0.9, bilateralPasses: 2, sigmaR: 0.055, minGradArea: 180}
			: detailName === 'medium' && rawOptions.detail === 'medium'
				? {maxAutoColors: 22, mergeDe: 0.022, speck: 5, tolerance: 0.42, bilateralPasses: 1, sigmaR: 0.036, minGradArea: 120}
				: detailLevel === 1
					? {maxAutoColors: 56, mergeDe: 0.009, speck: 2, tolerance: 0.17, bilateralPasses: 1, sigmaR: 0.014, minGradArea: 96}
					: {
						maxAutoColors: Math.round(lerp(10, 56, detailLevel)),
						mergeDe: lerp(0.042, 0.009, detailLevel),
						speck: Math.max(2, Math.round(lerp(16, 2, detailLevel))),
						tolerance: lerp(0.9, 0.17, detailLevel),
						bilateralPasses: detailLevel < 0.35 ? 2 : 1,
						sigmaR: lerp(0.055, 0.014, detailLevel),
						minGradArea: Math.round(lerp(180, 96, detailLevel)),
					})
		: (detailName === 'low'
			? {maxAutoColors: 10, mergeDe: 0.042, speck: 16, tolerance: 0.9, bilateralPasses: 2, sigmaR: 0.055, minGradArea: 180}
			: detailName === 'medium'
				? {maxAutoColors: 18, mergeDe: 0.024, speck: 5, tolerance: 0.45, bilateralPasses: 1, sigmaR: 0.04, minGradArea: 120}
				: {maxAutoColors: 32, mergeDe: 0.013, speck: 2, tolerance: 0.24, bilateralPasses: 1, sigmaR: 0.028, minGradArea: 84});
	const detailCfg = modeTune || rawOptions.tune ? {...baseCfg, ...modeTune, ...rawOptions.tune} : baseCfg;

	let workRgba = rgba, w = origW, h = origH;
	if (detailCfg.maxSide > 0 && Math.max(origW, origH) > detailCfg.maxSide) {
		const sc = detailCfg.maxSide / Math.max(origW, origH);
		w = Math.max(1, Math.round(origW * sc));
		h = Math.max(1, Math.round(origH * sc));
		workRgba = new Uint8Array(w * h * 4);
		for (let y = 0; y < h; y++) {
			const y0 = Math.floor(y * origH / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * origH / h));
			for (let x = 0; x < w; x++) {
				const x0 = Math.floor(x * origW / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * origW / w));
				let r = 0, g = 0, b = 0, a = 0, n = 0;
				for (let yy = y0; yy < y1; yy++) {
					const row = yy * origW;
					for (let xx = x0; xx < x1; xx++) {
						const o = (row + xx) * 4;
						r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2]; a += rgba[o + 3]; n++;
					}
				}
				const dst = (y * w + x) * 4, inv = 1 / n;
				workRgba[dst] = Math.round(r * inv);
				workRgba[dst + 1] = Math.round(g * inv);
				workRgba[dst + 2] = Math.round(b * inv);
				workRgba[dst + 3] = Math.round(a * inv);
			}
		}
	}
	const total = w * h;

	const requestedColors = rawOptions.colors === 'auto' || rawOptions.colors == null
		? 'auto'
		: Math.max(2, Math.min(64, Math.round(Number(rawOptions.colors) || 16)));
	const splitComponents = subpixelMdl || requestedColors === 2;
	const report = fraction => { if (typeof onProgress === 'function') onProgress(Math.max(0, Math.min(1, fraction))); };
	report(0.02);

	const srgbToLin = new Float32Array(256);
	for (let i = 0; i < 256; i++) {
		const v = i / 255;
		srgbToLin[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	}
	const CBRT_N = 4096;
	const cbrtLut = new Float32Array(CBRT_N + 1);
	if (detailCfg.crackFree) {
		for (let i = 0; i <= CBRT_N; i++) cbrtLut[i] = Math.cbrt(i / CBRT_N);
	}
	const fastCbrt = x => {
		if (x <= 0) return 0;
		if (x >= 1) return x === 1 ? 1 : Math.cbrt(x);
		const f = x * CBRT_N, idx = f | 0;
		return cbrtLut[idx] + (cbrtLut[idx + 1] - cbrtLut[idx]) * (f - idx);
	};
	const cbrtFn = detailCfg.crackFree ? fastCbrt : Math.cbrt;
	const linToSrgbByte = v => {
		const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
		return Math.max(0, Math.min(255, Math.round(c * 255)));
	};
	const hex2 = n => (n & 255).toString(16).padStart(2, '0');
	const rgbToHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);
	const fmtScale = subpixelMdl ? 100 : 10;
	const fmt = n => {
		const r = Math.round(n * fmtScale) / fmtScale;
		return Object.is(r, -0) ? '0' : String(r);
	};

	const linR = new Float32Array(total), linG = new Float32Array(total), linB = new Float32Array(total);
	const labL = new Float32Array(total), labA = new Float32Array(total), labB = new Float32Array(total);
	const opaque = new Uint8Array(total);
	let opaqueCount = 0, exactSameNeighbors = 0, neighborPairs = 0;

	for (let p = 0; p < total; p++) {
		const o = p * 4, a = workRgba[o + 3];
		if (a < 96) continue;
		opaque[p] = 1;
		opaqueCount++;
		const r = srgbToLin[workRgba[o]], g = srgbToLin[workRgba[o + 1]], b = srgbToLin[workRgba[o + 2]];
		linR[p] = r; linG[p] = g; linB[p] = b;
		const l = cbrtFn(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
		const m = cbrtFn(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
		const s = cbrtFn(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
		labL[p] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
		labA[p] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
		labB[p] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
		const x = p % w;
		if (x > 0 && opaque[p - 1]) {
			neighborPairs++;
			if (workRgba[o] === workRgba[o - 4] && workRgba[o + 1] === workRgba[o - 3] && workRgba[o + 2] === workRgba[o - 2]) exactSameNeighbors++;
		}
	}

	if (!opaqueCount) {
		return {
			svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${origW} ${origH}" width="${origW}" height="${origH}" data-rapier-traced="1"/>`,
			shapes: [], width: origW, height: origH, stats: {colors: 0, shapes: 0, mode: 'empty'},
		};
	}

	const stride = Math.max(1, Math.floor(total / 32768));
	const maxSamples = Math.ceil(total / stride) + 1;
	const sampleChromaBuf = new Float64Array(maxSamples), sampleLBuf = new Float64Array(maxSamples);
	const sampleABuf = new Float64Array(maxSamples), sampleBBuf = new Float64Array(maxSamples), samplePtsIdx = new Int32Array(maxSamples);
	let sampleLen = 0;
	for (let p = 0; p < total; p += stride) {
		if (!opaque[p]) continue;
		sampleChromaBuf[sampleLen] = Math.hypot(labA[p], labB[p]);
		sampleLBuf[sampleLen] = labL[p];
		sampleABuf[sampleLen] = labA[p];
		sampleBBuf[sampleLen] = labB[p];
		samplePtsIdx[sampleLen] = p;
		sampleLen++;
	}
	const sampleChroma = sampleChromaBuf.subarray(0, sampleLen).sort();
	const sampleL = sampleLBuf.subarray(0, sampleLen).sort();
	const sampleA = sampleABuf.subarray(0, sampleLen).sort();
	const sampleB = sampleBBuf.subarray(0, sampleLen).sort();
	const medA = sampleA[sampleLen >> 1] || 0;
	const medB = sampleB[sampleLen >> 1] || 0;
	const spreadBuf = new Float64Array(sampleLen);
	for (let i = 0; i < sampleLen; i++) {
		const p = samplePtsIdx[i];
		spreadBuf[i] = Math.hypot(labA[p] - medA, labB[p] - medB);
	}
	spreadBuf.sort();
	const p98Chroma = sampleChroma[Math.min(sampleLen - 1, Math.floor(sampleLen * 0.98))] || 0;
	const p98AbsChroma = p98Chroma;
	const p98ChromaSpread = spreadBuf[Math.min(sampleLen - 1, Math.floor(sampleLen * 0.98))] || 0;
	const p02L = sampleL[Math.floor(sampleLen * 0.02)] || 0;
	const p98L = sampleL[Math.min(sampleLen - 1, Math.floor(sampleLen * 0.98))] || 1;
	const flatGraphicRatio = neighborPairs > 0 ? exactSameNeighbors / neighborPairs : 0;
	const forcedInkMode = detailCfg.inkMode || null;
	const isInkScene = Boolean(forcedInkMode) || (!['line-art', 'bw', 'coloring', 'poster', 'silhouette'].includes(mode) && opaqueCount === total && (requestedColors === 2 ||
		(requestedColors === 'auto' && (subpixelMdl
			? (p98ChromaSpread < 0.026 && p98AbsChroma < 0.065 && p98L - p02L > 0.24)
			: (p98Chroma < 0.028 && p98L - p02L > 0.28)) && flatGraphicRatio < 0.92)));

	report(0.08);

	function boxBlurFloat(src, radius) {
		const tmp = new Float32Array(total), out = new Float32Array(total), R = Math.max(1, radius | 0);
		for (let y = 0; y < h; y++) {
			const row = y * w;
			let sum = 0, cnt = 0;
			for (let x = 0; x <= Math.min(w - 1, R); x++) { sum += src[row + x]; cnt++; }
			for (let x = 0; x < w; x++) {
				tmp[row + x] = sum / cnt;
				const addX = x + R + 1, remX = x - R;
				if (addX < w) { sum += src[row + addX]; cnt++; }
				if (remX >= 0) { sum -= src[row + remX]; cnt--; }
			}
		}
		for (let x = 0; x < w; x++) {
			let sum = 0, cnt = 0;
			for (let y = 0; y <= Math.min(h - 1, R); y++) { sum += tmp[y * w + x]; cnt++; }
			for (let y = 0; y < h; y++) {
				out[y * w + x] = sum / cnt;
				const addY = y + R + 1, remY = y - R;
				if (addY < h) { sum += tmp[addY * w + x]; cnt++; }
				if (remY >= 0) { sum -= tmp[remY * w + x]; cnt--; }
			}
		}
		return out;
	}

	const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];
	const add2 = (a, b) => [a[0] + b[0], a[1] + b[1]];
	const mul2 = (a, k) => [a[0] * k, a[1] * k];
	const dot2 = (a, b) => a[0] * b[0] + a[1] * b[1];
	const len2 = a => Math.hypot(a[0], a[1]);
	const unit2 = a => { const l = len2(a) || 1; return [a[0] / l, a[1] / l]; };

	function ringSignedArea(ring) {
		let s = 0;
		for (let i = 0, n = ring.length; i < n; i++) {
			const a = ring[i], b = ring[(i + 1) % n];
			s += a[0] * b[1] - b[0] * a[1];
		}
		return s * 0.5;
	}

	const maxEdges = (w + 8) * (h + 8) * 2;
	const edgeLinkMark = new Int32Array(maxEdges);
	const edgePtMark = new Int32Array(maxEdges);
	const edgeWalkMark = new Int32Array(maxEdges);
	const edgeNext = new Int32Array(maxEdges);
	const edgeStarts = new Int32Array(maxEdges);
	const edgePtX = new Float64Array(maxEdges);
	const edgePtY = new Float64Array(maxEdges);
	let contourEpoch = 0;

	function extractContours(field, bw, bh, bx0, by0, level = 0.5, activeCells = null, activeLen = 0) {
		const W = bw + 2, H = bh + 2;
		const epoch = ++contourEpoch;
		let startsLen = 0;
		const edgeKey = (x, y, e) => e === 0 ? (y * W + x) * 2 : e === 2 ? ((y + 1) * W + x) * 2 : e === 3 ? (y * W + x) * 2 + 1 : (y * W + x + 1) * 2 + 1;
		const setInterp = (k, x0, y0, x1, y1) => {
			const a = field[y0 * W + x0], b = field[y1 * W + x1];
			if (x0 === 0 && x1 === 1 && bx0 === 0 && b >= level) { edgePtX[k] = 0; edgePtY[k] = by0 + y0 - 0.5; return; }
			if (x1 === 0 && x0 === 1 && bx0 === 0 && a >= level) { edgePtX[k] = 0; edgePtY[k] = by0 + y0 - 0.5; return; }
			if (x1 === W - 1 && x0 === bw && bx0 + bw === w && a >= level) { edgePtX[k] = w; edgePtY[k] = by0 + y0 - 0.5; return; }
			if (x0 === W - 1 && x1 === bw && bx0 + bw === w && b >= level) { edgePtX[k] = w; edgePtY[k] = by0 + y0 - 0.5; return; }
			if (y0 === 0 && y1 === 1 && by0 === 0 && b >= level) { edgePtX[k] = bx0 + x0 - 0.5; edgePtY[k] = 0; return; }
			if (y1 === 0 && y0 === 1 && by0 === 0 && a >= level) { edgePtX[k] = bx0 + x0 - 0.5; edgePtY[k] = 0; return; }
			if (y1 === H - 1 && y0 === bh && by0 + bh === h && a >= level) { edgePtX[k] = bx0 + x0 - 0.5; edgePtY[k] = h; return; }
			if (y0 === H - 1 && y1 === bh && by0 + bh === h && b >= level) { edgePtX[k] = bx0 + x0 - 0.5; edgePtY[k] = h; return; }
			const t = Math.abs(b - a) > 1e-6 ? Math.max(0.02, Math.min(0.98, (level - a) / (b - a))) : 0.5;
			edgePtX[k] = bx0 + (x0 + (x1 - x0) * t) - 0.5;
			edgePtY[k] = by0 + (y0 + (y1 - y0) * t) - 0.5;
		};
		const ensurePt = (k, x, y, e) => {
			if (edgePtMark[k] === epoch) return;
			edgePtMark[k] = epoch;
			if (e === 0) setInterp(k, x, y, x + 1, y);
			else if (e === 1) setInterp(k, x + 1, y, x + 1, y + 1);
			else if (e === 2) setInterp(k, x, y + 1, x + 1, y + 1);
			else setInterp(k, x, y, x, y + 1);
		};
		const link = (x, y, from, to) => {
			const ka = edgeKey(x, y, from), kb = edgeKey(x, y, to);
			if (edgeLinkMark[ka] !== epoch) edgeStarts[startsLen++] = ka;
			edgeLinkMark[ka] = epoch;
			edgeNext[ka] = kb;
			ensurePt(ka, x, y, from);
			ensurePt(kb, x, y, to);
		};
		const stepCell = (x, y) => {
			const base = y * W + x;
			const v0 = field[base], v1 = field[base + 1], v2 = field[base + W + 1], v3 = field[base + W];
			const c = (v0 >= level ? 8 : 0) | (v1 >= level ? 4 : 0) | (v2 >= level ? 2 : 0) | (v3 >= level ? 1 : 0);
			if (c === 0 || c === 15) return;
			const center = (v0 + v1 + v2 + v3) * 0.25 >= level;
			switch (c) {
				case 1: link(x, y, 3, 2); break;
				case 2: link(x, y, 2, 1); break;
				case 3: link(x, y, 3, 1); break;
				case 4: link(x, y, 1, 0); break;
				case 6: link(x, y, 2, 0); break;
				case 7: link(x, y, 3, 0); break;
				case 8: link(x, y, 0, 3); break;
				case 9: link(x, y, 0, 2); break;
				case 11: link(x, y, 0, 1); break;
				case 12: link(x, y, 1, 3); break;
				case 13: link(x, y, 1, 2); break;
				case 14: link(x, y, 2, 3); break;
				case 5: if (center) { link(x, y, 3, 0); link(x, y, 1, 2); } else { link(x, y, 1, 0); link(x, y, 3, 2); } break;
				case 10: if (center) { link(x, y, 0, 1); link(x, y, 2, 3); } else { link(x, y, 0, 3); link(x, y, 2, 1); } break;
			}
		};
		if (activeCells) {
			for (let i = 0; i < activeLen; i++) {
				const cIdx = activeCells[i], x = cIdx % W, y = (cIdx - x) / W;
				stepCell(x, y);
			}
		} else {
			for (let y = 0; y < H - 1; y++) {
				for (let x = 0; x < W - 1; x++) stepCell(x, y);
			}
		}
		const cornerBridge = (a, b) => {
			if ((a[0] === 0 && b[1] === 0 && a[1] <= 1 && b[0] <= 1) || (a[1] === 0 && b[0] === 0 && a[0] <= 1 && b[1] <= 1)) return [0, 0];
			if ((a[1] === 0 && b[0] === w && a[0] >= w - 1 && b[1] <= 1) || (a[0] === w && b[1] === 0 && a[1] <= 1 && b[0] >= w - 1)) return [w, 0];
			if ((a[0] === w && b[1] === h && a[1] >= h - 1 && b[0] >= w - 1) || (a[1] === h && b[0] === w && a[0] >= w - 1 && b[1] >= h - 1)) return [w, h];
			if ((a[1] === h && b[0] === 0 && a[0] <= 1 && b[1] >= h - 1) || (a[0] === 0 && b[1] === h && a[1] >= h - 1 && b[0] <= 1)) return [0, h];
			return null;
		};
		const rings = [];
		for (let i = 0; i < startsLen; i++) {
			const start = edgeStarts[i];
			if (edgeWalkMark[start] === epoch) continue;
			const ring = [];
			for (let cur = start; edgeLinkMark[cur] === epoch && edgeWalkMark[cur] !== epoch; cur = edgeNext[cur]) {
				edgeWalkMark[cur] = epoch;
				const clamped = [Math.max(0, Math.min(w, edgePtX[cur])), Math.max(0, Math.min(h, edgePtY[cur]))];
				if (!ring.length || Math.hypot(clamped[0] - ring[ring.length - 1][0], clamped[1] - ring[ring.length - 1][1]) > 1e-4) {
					if (detailCfg.crackFree && ring.length) {
						const cb = cornerBridge(ring[ring.length - 1], clamped);
						if (cb) ring.push(cb);
					}
					ring.push(clamped);
				}
			}
			if (detailCfg.crackFree && ring.length >= 2) {
				const cb = cornerBridge(ring[ring.length - 1], ring[0]);
				if (cb) ring.push(cb);
			}
			if (ring.length >= 3 && Math.abs(ringSignedArea(ring)) >= 0.35) rings.push(ring);
		}
		return rings;
	}

	function detectCorners(ring, angleDeg = 52, reach = 1.75) {
		const n = ring.length;
		if (n < 6) return [0];
		const turns = new Float32Array(n);
		const walk = (idx, dir) => {
			let d = 0, j = idx;
			for (let steps = 0; steps < n && d < reach; steps++) {
				const k = (j + dir + n) % n;
				d += len2(sub2(ring[k], ring[j]));
				j = k;
			}
			return ring[j];
		};
		for (let i = 0; i < n; i++) {
			const a = unit2(sub2(ring[i], walk(i, -1)));
			const b = unit2(sub2(walk(i, 1), ring[i]));
			turns[i] = Math.acos(Math.max(-1, Math.min(1, dot2(a, b)))) * 180 / Math.PI;
		}
		if (detailCfg.crackFree) {
			const borderMask = idx => {
				const p = ring[idx];
				return (p[0] <= 0.02 ? 1 : 0) | (p[0] >= w - 0.02 ? 2 : 0) | (p[1] <= 0.02 ? 4 : 0) | (p[1] >= h - 0.02 ? 8 : 0);
			};
			const isBorderCorner = new Uint8Array(n);
			const raw = [];
			for (let i = 0; i < n; i++) {
				const bm = borderMask(i);
				if (bm !== 0 && (bm !== borderMask((i + n - 1) % n) || bm !== borderMask((i + 1) % n))) {
					isBorderCorner[i] = 1;
					raw.push(i);
				} else if (turns[i] >= angleDeg && turns[i] >= turns[(i + n - 1) % n] && turns[i] > turns[(i + 1) % n]) {
					raw.push(i);
				}
			}
			const kept = [];
			for (const idx of raw) {
				if (!kept.length || isBorderCorner[idx] || isBorderCorner[kept[kept.length - 1]] || len2(sub2(ring[idx], ring[kept[kept.length - 1]])) > reach * 0.9) kept.push(idx);
				else if (turns[idx] > turns[kept[kept.length - 1]]) kept[kept.length - 1] = idx;
			}
			if (kept.length > 1 && !isBorderCorner[kept[0]] && !isBorderCorner[kept[kept.length - 1]] && len2(sub2(ring[kept[0]], ring[kept[kept.length - 1]])) <= reach * 0.9) {
				if (turns[kept[kept.length - 1]] > turns[kept[0]]) kept.shift();
				else kept.pop();
			}
			return kept;
		}
		const raw = [];
		for (let i = 0; i < n; i++) {
			if (turns[i] >= angleDeg && turns[i] >= turns[(i + n - 1) % n] && turns[i] > turns[(i + 1) % n]) raw.push(i);
		}
		const kept = [];
		for (const idx of raw) {
			if (!kept.length || len2(sub2(ring[idx], ring[kept[kept.length - 1]])) > reach * 0.9) kept.push(idx);
			else if (turns[idx] > turns[kept[kept.length - 1]]) kept[kept.length - 1] = idx;
		}
		if (kept.length > 1 && len2(sub2(ring[kept[0]], ring[kept[kept.length - 1]])) <= reach * 0.9) {
			if (turns[kept[kept.length - 1]] > turns[kept[0]]) kept.shift();
			else kept.pop();
		}
		return kept;
	}

	function taubinSmooth(ring, cornerSet) {
		const n = ring.length;
		if (n < 6) return ring;
		let cur = ring;
		for (const weight of [0.33, -0.34]) {
			const nxt = new Array(n);
			for (let i = 0; i < n; i++) {
				if (cornerSet.has(i)) { nxt[i] = cur[i]; continue; }
				const prev = cur[(i + n - 1) % n], p = cur[i], after = cur[(i + 1) % n];
				const onXEdge = p[0] <= 0.02 || p[0] >= w - 0.02;
				const onYEdge = p[1] <= 0.02 || p[1] >= h - 0.02;
				nxt[i] = [
					onXEdge ? p[0] : p[0] + weight * (0.5 * (prev[0] + after[0]) - p[0]),
					onYEdge ? p[1] : p[1] + weight * (0.5 * (prev[1] + after[1]) - p[1]),
				];
			}
			cur = nxt;
		}
		return cur;
	}

	const bezAt = (b, t) => {
		const s = 1 - t, s2 = s * s, t2 = t * t;
		return [
			b[0][0] * s2 * s + 3 * b[1][0] * s2 * t + 3 * b[2][0] * s * t2 + b[3][0] * t2 * t,
			b[0][1] * s2 * s + 3 * b[1][1] * s2 * t + 3 * b[2][1] * s * t2 + b[3][1] * t2 * t,
		];
	};

	let sharedU = new Float64Array(4096);
	function chordParamsRange(pts, lo, hi) {
		const len = hi - lo + 1;
		if (sharedU.length < len) sharedU = new Float64Array(len * 2);
		sharedU[0] = 0;
		for (let i = 1; i < len; i++) {
			const a = pts[lo + i], b = pts[lo + i - 1];
			sharedU[i] = sharedU[i - 1] + Math.hypot(a[0] - b[0], a[1] - b[1]);
		}
		const totalLen = sharedU[len - 1] || 1;
		for (let i = 1; i < len; i++) sharedU[i] /= totalLen;
		sharedU[len - 1] = 1;
		return sharedU;
	}

	function generateBezierRange(pts, lo, hi, u, t1, t2) {
		const first = pts[lo], last = pts[hi], len = hi - lo + 1;
		const f0 = first[0], f1 = first[1], l0 = last[0], l1 = last[1];
		const t1x = t1[0], t1y = t1[1], t2x = t2[0], t2y = t2[1];
		let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
		for (let i = 0; i < len; i++) {
			const t = u[i], s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t;
			const a1x = t1x * b1, a1y = t1y * b1, a2x = t2x * b2, a2y = t2y * b2;
			c00 += a1x * a1x + a1y * a1y;
			c01 += a1x * a2x + a1y * a2y;
			c11 += a2x * a2x + a2y * a2y;
			const k0 = s * s * s + b1, k1 = b2 + t * t * t;
			const p = pts[lo + i];
			const tx = p[0] - (f0 * k0 + l0 * k1);
			const ty = p[1] - (f1 * k0 + l1 * k1);
			x0 += a1x * tx + a1y * ty;
			x1 += a2x * tx + a2y * ty;
		}
		const det = c00 * c11 - c01 * c01, span = Math.hypot(l0 - f0, l1 - f1);
		let alpha1 = Math.abs(det) > 1e-9 ? (x0 * c11 - x1 * c01) / det : 0;
		let alpha2 = Math.abs(det) > 1e-9 ? (c00 * x1 - c01 * x0) / det : 0;
		if (alpha1 < span * 1e-4 || alpha2 < span * 1e-4 || alpha1 > span * 2.5 || alpha2 > span * 2.5) {
			alpha1 = alpha2 = span / 3;
		}
		return [first, [f0 + t1x * alpha1, f1 + t1y * alpha1], [l0 + t2x * alpha2, l1 + t2y * alpha2], last];
	}

	function maxBezierErrorRange(pts, lo, hi, bez, u) {
		let maxErr = 0, split = (hi - lo + 1) >> 1;
		const len = hi - lo + 1;
		const b0x = bez[0][0], b0y = bez[0][1], b1x = bez[1][0], b1y = bez[1][1], b2x = bez[2][0], b2y = bez[2][1], b3x = bez[3][0], b3y = bez[3][1];
		for (let i = 1; i < len - 1; i++) {
			const t = u[i], s = 1 - t, s2 = s * s, t2 = t * t;
			const qx = b0x * s2 * s + 3 * b1x * s2 * t + 3 * b2x * s * t2 + b3x * t2 * t;
			const qy = b0y * s2 * s + 3 * b1y * s2 * t + 3 * b2y * s * t2 + b3y * t2 * t;
			const p = pts[lo + i], dx = qx - p[0], dy = qy - p[1], e = dx * dx + dy * dy;
			if (e >= maxErr) { maxErr = e; split = i; }
		}
		return [maxErr, lo + split];
	}

	function newtonStep(b, p, t) {
		const s = 1 - t, s2 = s * s, t2 = t * t;
		const b0x = b[0][0], b0y = b[0][1], b1x = b[1][0], b1y = b[1][1], b2x = b[2][0], b2y = b[2][1], b3x = b[3][0], b3y = b[3][1];
		const qx = b0x * s2 * s + 3 * b1x * s2 * t + 3 * b2x * s * t2 + b3x * t2 * t;
		const qy = b0y * s2 * s + 3 * b1y * s2 * t + 3 * b2y * s * t2 + b3y * t2 * t;
		const d1x = 3 * ((b1x - b0x) * s * s + 2 * (b2x - b1x) * s * t + (b3x - b2x) * t * t);
		const d1y = 3 * ((b1y - b0y) * s * s + 2 * (b2y - b1y) * s * t + (b3y - b2y) * t * t);
		const d2x = 6 * ((b2x - 2 * b1x + b0x) * s + (b3x - 2 * b2x + b1x) * t);
		const d2y = 6 * ((b2y - 2 * b1y + b0y) * s + (b3y - 2 * b2y + b1y) * t);
		const rx = qx - p[0], ry = qy - p[1];
		const den = d1x * d1x + d1y * d1y + rx * d2x + ry * d2y;
		return Math.abs(den) > 1e-9 ? Math.max(0, Math.min(1, t - (rx * d1x + ry * d1y) / den)) : t;
	}

	function fitCubicSpan(pts, t1, t2, tol, out, depth = 0, lo = 0, hi = pts.length - 1) {
		const count = hi - lo + 1;
		if (count <= 2) {
			const a = pts[lo], b = pts[hi], d = Math.hypot(b[0] - a[0], b[1] - a[1]) / 3;
			out.push([a, [a[0] + t1[0] * d, a[1] + t1[1] * d], [b[0] + t2[0] * d, b[1] + t2[1] * d], b]);
			return;
		}
		const a = pts[lo], b = pts[hi], dxAB = b[0] - a[0], dyAB = b[1] - a[1], chord = Math.hypot(dxAB, dyAB);
		if (chord > 1e-6) {
			let maxLineOff = 0;
			for (let i = lo + 1; i < hi; i++) {
				const off = Math.abs((pts[i][0] - a[0]) * dyAB - (pts[i][1] - a[1]) * dxAB) / chord;
				if (off > maxLineOff) maxLineOff = off;
			}
			if (maxLineOff <= tol * 0.55) {
				const dir = unit2([dxAB, dyAB]);
				const third = chord / 3;
				out.push([a, [a[0] + dir[0] * third, a[1] + dir[1] * third], [b[0] - dir[0] * third, b[1] - dir[1] * third], b]);
				return;
			}
		}
		if (detailCfg.crackFree && count > 96) {
			const mid = (lo + hi) >> 1;
			const prev = pts[Math.max(lo, mid - 2)], next = pts[Math.min(hi, mid + 2)];
			const center = unit2(sub2(prev, next));
			fitCubicSpan(pts, t1, center, tol, out, depth, lo, mid);
			fitCubicSpan(pts, [-center[0], -center[1]], t2, tol, out, depth, mid, hi);
			return;
		}
		const tol2 = tol * tol;
		const u = chordParamsRange(pts, lo, hi);
		let bez = generateBezierRange(pts, lo, hi, u, t1, t2);
		let [err, split] = maxBezierErrorRange(pts, lo, hi, bez, u);
		if (err <= tol2 || depth >= 12) { out.push(bez); return; }
		if (err <= tol2 * 16) {
			const maxIter = detailCfg.crackFree ? 4 : 5;
			for (let iter = 0; iter < maxIter; iter++) {
				for (let k = 1; k < count - 1; k++) u[k] = newtonStep(bez, pts[lo + k], u[k]);
				bez = generateBezierRange(pts, lo, hi, u, t1, t2);
				[err, split] = maxBezierErrorRange(pts, lo, hi, bez, u);
				if (err <= tol2) { out.push(bez); return; }
			}
		}
		const prev = pts[Math.max(lo, split - 2)], next = pts[Math.min(hi, split + 2)];
		const center = unit2(sub2(prev, next));
		fitCubicSpan(pts, t1, center, tol, out, depth + 1, lo, split);
		fitCubicSpan(pts, [-center[0], -center[1]], t2, tol, out, depth + 1, split, hi);
	}

	function fitRingCurves(rawRing, tol) {
		const cornerIndices = detectCorners(rawRing, 52, 1.75);
		const cornerSet = new Set(cornerIndices);
		const ring = rawRing.length >= 10 ? taubinSmooth(rawRing, cornerSet) : rawRing;
		const n = ring.length, curves = [];
		const reach = 1.6;
		const tangentAt = (idx, dir) => {
			let d = 0, j = idx;
			for (let steps = 0; steps < n && d < reach; steps++) {
				const k = (j + dir + n) % n;
				d += len2(sub2(ring[k], ring[j]));
				j = k;
				if (detailCfg.crackFree && cornerSet.has(k)) break;
			}
			return unit2(sub2(ring[j], ring[idx]));
		};
		const starts = cornerIndices.length ? cornerIndices : [0];
		const smoothLoop = cornerIndices.length === 0;
		for (let s = 0; s < starts.length; s++) {
			const a = starts[s], b = starts[(s + 1) % starts.length], run = [];
			for (let i = a; ; i = (i + 1) % n) {
				run.push(ring[i]);
				if (i === b && run.length > 1) break;
				if (run.length > n + 1) break;
			}
			if (run.length < 2) continue;
			const t1 = smoothLoop ? unit2(sub2(ring[(a + 2) % n], ring[(a + n - 2) % n])) : tangentAt(a, 1);
			const t2 = smoothLoop
				? (starts.length === 1 ? [-t1[0], -t1[1]] : (() => { const v = unit2(sub2(ring[(b + 2) % n], ring[(b + n - 2) % n])); return [-v[0], -v[1]]; })())
				: tangentAt(b, -1);
			fitCubicSpan(run, t1, t2, tol, curves);
		}
		return {ring, curves, corners: cornerIndices.length};
	}

	function recognizePrimitive(ring, cornerCount) {
		const n = ring.length;
		if (n < 8) return null;
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const [x, y] of ring) {
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
		const bw = maxX - minX, bh = maxY - minY;
		if (bw < 3 || bh < 3) return null;
		const area = Math.abs(ringSignedArea(ring));

		const rectArea = bw * bh;
		if (Math.abs(area - rectArea) / rectArea < 0.025) {
			let maxEdgeDist = 0;
			for (const [x, y] of ring) {
				const d = Math.min(Math.abs(x - minX), Math.abs(x - maxX), Math.abs(y - minY), Math.abs(y - maxY));
				if (d > maxEdgeDist) maxEdgeDist = d;
			}
			if (maxEdgeDist <= 0.5) {
				const rx = Math.abs(minX) < 0.4 ? 0 : minX;
				const ry = Math.abs(minY) < 0.4 ? 0 : minY;
				const rw = Math.abs(maxX - w) < 0.4 ? w - rx : maxX - rx;
				const rh = Math.abs(maxY - h) < 0.4 ? h - ry : maxY - ry;
				return {kind: 'rect', x: rx, y: ry, w: rw, h: rh, cx: rx + rw / 2, cy: ry + rh / 2};
			}
		}

		if (cornerCount <= 1 && n >= 14 && bw >= 6 && bh >= 6) {
			let mx = 0, my = 0;
			for (const [x, y] of ring) { mx += x; my += y; }
			mx /= n; my /= n;
			let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
			for (const [x, y] of ring) {
				const u = x - mx, v = y - my, u2 = u * u, v2 = v * v;
				suu += u2; suv += u * v; svv += v2;
				suuu += u2 * u; svvv += v2 * v; suvv += u * v2; svuu += v * u2;
			}
			const det = suu * svv - suv * suv;
			if (Math.abs(det) > 1e-6) {
				const uc = 0.5 * ((suuu + suvv) * svv - (svvv + svuu) * suv) / det;
				const vc = 0.5 * (suu * (svvv + svuu) - suv * (suuu + suvv)) / det;
				const cx = mx + uc, cy = my + vc;
				const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
				let sumSq = 0, maxErr = 0;
				for (const [x, y] of ring) {
					const err = Math.abs(Math.hypot(x - cx, y - cy) - r);
					sumSq += err * err;
					if (err > maxErr) maxErr = err;
				}
				const rms = Math.sqrt(sumSq / n);
				const circleArea = Math.PI * r * r;
				if (rms <= 0.35 && maxErr <= 0.8 && Math.abs(area - circleArea) / circleArea < 0.035) {
					return {kind: 'circle', cx, cy, r};
				}
			}
			const ecx = (minX + maxX) * 0.5, ecy = (minY + maxY) * 0.5, rx = bw * 0.5, ry = bh * 0.5;
			const ellArea = Math.PI * rx * ry;
			if (Math.abs(area - ellArea) / ellArea < 0.032) {
				let sumSq = 0, maxErr = 0, meanR = Math.sqrt(rx * ry);
				for (const [x, y] of ring) {
					const q = Math.hypot((x - ecx) / rx, (y - ecy) / ry);
					const err = Math.abs(q - 1) * meanR;
					sumSq += err * err;
					if (err > maxErr) maxErr = err;
				}
				if (Math.sqrt(sumSq / n) <= 0.35 && maxErr <= 0.82) {
					return {kind: 'ellipse', cx: ecx, cy: ecy, rx, ry, rot: 0};
				}
			}
		}
		return null;
	}

	function curvesToSvgPath(subpaths) {
		let d = '';
		for (const curves of subpaths) {
			if (!curves.length) continue;
			d += `M${fmt(curves[0][0][0])} ${fmt(curves[0][0][1])}`;
			for (const [a, b, c, e] of curves) {
				const chord = len2(sub2(e, a));
				const offB = chord > 1e-6 ? Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				const offC = chord > 1e-6 ? Math.abs((c[0] - a[0]) * (e[1] - a[1]) - (c[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				if (offB < 0.09 && offC < 0.09) d += `L${fmt(e[0])} ${fmt(e[1])}`;
				else d += `C${fmt(b[0])} ${fmt(b[1])} ${fmt(c[0])} ${fmt(c[1])} ${fmt(e[0])} ${fmt(e[1])}`;
			}
			d += 'Z';
		}
		return d;
	}

	function curvesToOrnamentPath(subpaths, ox, oy, scale) {
		let out = '';
		const sep = v => (v >= 0 ? ' ' : '') + v;
		for (const curves of subpaths) {
			if (!curves.length) continue;
			const x0 = Math.round((curves[0][0][0] - ox) * scale);
			const y0 = Math.round((curves[0][0][1] - oy) * scale);
			let px = x0, py = y0, segs = '', last = '', count = 0;
			for (const [a, b, c, e] of curves) {
				const ex = Math.round((e[0] - ox) * scale), ey = Math.round((e[1] - oy) * scale);
				const dxEA = e[0] - a[0], dyEA = e[1] - a[1], chord = Math.hypot(dxEA, dyEA);
				const offB = chord > 1e-6 ? Math.abs((b[0] - a[0]) * dyEA - (b[1] - a[1]) * dxEA) / chord : 0;
				const offC = chord > 1e-6 ? Math.abs((c[0] - a[0]) * dyEA - (c[1] - a[1]) * dxEA) / chord : 0;
				if (offB < 0.09 && offC < 0.09) {
					if (ex === px && ey === py) continue;
					const n0 = ex - px, n1 = ey - py;
					segs += (last === 'l' ? (n0 < 0 ? '' : ' ') : 'l') + n0 + sep(n1);
					last = 'l';
				} else {
					const bx = Math.round((b[0] - ox) * scale), by = Math.round((b[1] - oy) * scale);
					const cx = Math.round((c[0] - ox) * scale), cy = Math.round((c[1] - oy) * scale);
					if (bx === px && by === py && cx === px && cy === py && ex === px && ey === py) continue;
					const n0 = bx - px, n1 = by - py, n2 = cx - px, n3 = cy - py, n4 = ex - px, n5 = ey - py;
					segs += (last === 'c' ? (n0 < 0 ? '' : ' ') : 'c') + n0 + sep(n1) + sep(n2) + sep(n3) + sep(n4) + sep(n5);
					last = 'c';
				}
				px = ex; py = ey; count++;
			}
			if (!count) continue;
			out += 'M' + x0 + sep(y0) + segs + 'z';
		}
		return out;
	}

	const sxOut = origW / w, syOut = origH / h;
	const defs = [];
	const svgElements = [];
	const drawShapes = [];
	let gradSerial = 0;

	function emitShapeRecord(prim, subpaths, fillHex, gradientDef, bbox, opacity = 1) {
		const opAttr = opacity < 0.995 ? ` fill-opacity="${fmt(opacity)}"` : '';
		let fillAttr = `fill="${fillHex}"`;
		if (gradientDef) {
			const gid = `tg${++gradSerial}`;
			defs.push(gradientDef(gid));
			fillAttr = `fill="url(#${gid})"`;
		}
		if (prim) {
			if (prim.kind === 'rect') {
				svgElements.push(`<rect x="${fmt(prim.x)}" y="${fmt(prim.y)}" width="${fmt(prim.w)}" height="${fmt(prim.h)}" ${fillAttr}${opAttr}/>`);
				if (includeShapes) {
					drawShapes.push({
						recognized: 'rect', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
						geom: {cx: prim.cx * sxOut, cy: prim.cy * syOut, w: Math.max(1, prim.w * sxOut), h: Math.max(1, prim.h * syOut), rot: 0},
					});
				}
				return;
			}
			if (prim.kind === 'circle') {
				svgElements.push(`<circle cx="${fmt(prim.cx)}" cy="${fmt(prim.cy)}" r="${fmt(prim.r)}" ${fillAttr}${opAttr}/>`);
				if (includeShapes) {
					drawShapes.push({
						recognized: 'circle', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
						geom: {cx: prim.cx * sxOut, cy: prim.cy * syOut, r: Math.max(0.5, prim.r * ((sxOut + syOut) * 0.5))},
					});
				}
				return;
			}
			if (prim.kind === 'ellipse') {
				svgElements.push(`<ellipse cx="${fmt(prim.cx)}" cy="${fmt(prim.cy)}" rx="${fmt(prim.rx)}" ry="${fmt(prim.ry)}" ${fillAttr}${opAttr}/>`);
				if (includeShapes) {
					drawShapes.push({
						recognized: 'ellipse', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
						geom: {cx: prim.cx * sxOut, cy: prim.cy * syOut, rx: Math.max(0.5, prim.rx * sxOut), ry: Math.max(0.5, prim.ry * syOut), rot: 0},
					});
				}
				return;
			}
		}
		const svgD = curvesToSvgPath(subpaths);
		if (!svgD) return;
		svgElements.push(`<path d="${svgD}" ${fillAttr}${opAttr} fill-rule="evenodd"/>`);
		if (!includeShapes) return;
		const ox = bbox[0], oy = bbox[1], bw = Math.max(1, bbox[2] - bbox[0]), bh = Math.max(1, bbox[3] - bbox[1]);
		const maxSide = Math.max(bw, bh);
		const scale = Math.max(1, Math.min(16, Math.floor(262144 / maxSide)));
		const ow = Math.max(1, Math.round(bw * scale)), oh = Math.max(1, Math.round(bh * scale));
		const ornD = curvesToOrnamentPath(subpaths, ox, oy, scale);
		if (ornD && ornD.length <= 950000) {
			drawShapes.push({
				recognized: 'ornament', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
				geom: {cx: (ox + bw / 2) * sxOut, cy: (oy + bh / 2) * syOut, w: bw * sxOut, h: bh * syOut, rot: 0},
				ornament: {w: ow, h: oh, d: ornD},
			});
		}
	}

	function curvesToOpenSvgPath(curves, closed = false) {
		if (!curves.length) return '';
		let d = `M${fmt(curves[0][0][0])} ${fmt(curves[0][0][1])}`;
		for (const [a, b, c, e] of curves) {
			const chord = len2(sub2(e, a));
			const offB = chord > 1e-6 ? Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0])) / chord : 0;
			const offC = chord > 1e-6 ? Math.abs((c[0] - a[0]) * (e[1] - a[1]) - (c[1] - a[1]) * (e[0] - a[0])) / chord : 0;
			if (offB < 0.09 && offC < 0.09) d += `L${fmt(e[0])} ${fmt(e[1])}`;
			else d += `C${fmt(b[0])} ${fmt(b[1])} ${fmt(c[0])} ${fmt(c[1])} ${fmt(e[0])} ${fmt(e[1])}`;
		}
		if (closed) d += 'Z';
		return d;
	}

	function fitOpenChainCurves(rawPts, tol) {
		const n = rawPts.length;
		if (n < 2) return [];
		if (n === 2) {
			const a = rawPts[0], b = rawPts[1], dir = unit2(sub2(b, a)), d = len2(sub2(b, a)) / 3;
			return [[a, add2(a, mul2(dir, d)), add2(b, mul2(dir, -d)), b]];
		}
		const corners = [0];
		const reach = 2.0;
		for (let i = 1; i < n - 1; i++) {
			let dPrev = 0, jPrev = i;
			while (jPrev > 0 && dPrev < reach) { dPrev += len2(sub2(rawPts[jPrev], rawPts[jPrev - 1])); jPrev--; }
			let dNext = 0, jNext = i;
			while (jNext < n - 1 && dNext < reach) { dNext += len2(sub2(rawPts[jNext + 1], rawPts[jNext])); jNext++; }
			if (dPrev < 0.8 || dNext < 0.8) continue;
			const v1 = unit2(sub2(rawPts[i], rawPts[jPrev])), v2 = unit2(sub2(rawPts[jNext], rawPts[i]));
			const ang = Math.acos(Math.max(-1, Math.min(1, dot2(v1, v2)))) * 180 / Math.PI;
			if (ang >= 58 && i - corners[corners.length - 1] >= 2) corners.push(i);
		}
		corners.push(n - 1);
		const cornerSet = new Set(corners);

		let pts = rawPts;
		if (n >= 5) {
			for (const wt of [0.38, -0.36, 0.32, -0.31]) {
				const nxt = new Array(n);
				for (let i = 0; i < n; i++) {
					if (cornerSet.has(i)) { nxt[i] = pts[i]; continue; }
					const prev = pts[i - 1], cur = pts[i], after = pts[i + 1];
					nxt[i] = [
						cur[0] + wt * (0.5 * (prev[0] + after[0]) - cur[0]),
						cur[1] + wt * (0.5 * (prev[1] + after[1]) - cur[1]),
					];
				}
				pts = nxt;
			}
		}

		const curves = [];
		for (let s = 0; s + 1 < corners.length; s++) {
			const a = corners[s], b = corners[s + 1];
			const span = pts.slice(a, b + 1);
			if (span.length < 2) continue;
			const i1 = Math.min(span.length - 1, 2), i2 = Math.max(0, span.length - 3);
			const t1 = unit2(sub2(span[i1], span[0]));
			const t2 = unit2(sub2(span[i2], span[span.length - 1]));
			fitCubicSpan(span, t1, t2, tol, curves);
		}
		return curves;
	}

	function sampleCurvesPolyline(curves, closed = false, stepPx = 1.6) {
		const pts = [];
		if (!curves.length) return pts;
		pts.push([curves[0][0][0], curves[0][0][1], 0]);
		for (const b of curves) {
			const approx = len2(sub2(b[1], b[0])) + len2(sub2(b[2], b[1])) + len2(sub2(b[3], b[2]));
			const steps = Math.max(1, Math.min(32, Math.ceil(approx / stepPx)));
			for (let k = 1; k <= steps; k++) {
				const q = bezAt(b, k / steps);
				const prev = pts[pts.length - 1];
				if (Math.hypot(q[0] - prev[0], q[1] - prev[1]) > 0.05) pts.push([q[0], q[1], 0]);
			}
		}
		if (closed && pts.length >= 3) {
			const first = pts[0], last = pts[pts.length - 1];
			if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 0.05) pts.push([first[0], first[1], 0]);
		}
		return pts;
	}

	if (mode === 'line-art') {
		const strokeOverride = typeof rawOptions.color === 'string' && /^#[0-9a-f]{6}$/i.test(rawOptions.color.trim())
			? rawOptions.color.trim().toLowerCase()
			: null;

		const envR = Math.max(12, Math.min(48, Math.floor(Math.min(w, h) / 14)));
		const blur1 = boxBlurFloat(labL, envR);
		const liftL = new Float32Array(total);
		for (let p = 0; p < total; p++) liftL[p] = Math.max(labL[p], blur1[p]);
		const envL = boxBlurFloat(liftL, Math.max(6, envR >> 1));

		const sL = new Float32Array(labL), sA = new Float32Array(labA), sB = new Float32Array(labB);
		if (flatGraphicRatio < 0.85) {
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (!opaque[p]) continue;
					sL[p] = (4 * labL[p] + 2 * (labL[p - 1] + labL[p + 1] + labL[p - w] + labL[p + w])
						+ (labL[p - w - 1] + labL[p - w + 1] + labL[p + w - 1] + labL[p + w + 1])) / 16;
					sA[p] = (4 * labA[p] + 2 * (labA[p - 1] + labA[p + 1] + labA[p - w] + labA[p + w])
						+ (labA[p - w - 1] + labA[p - w + 1] + labA[p + w - 1] + labA[p + w + 1])) / 16;
					sB[p] = (4 * labB[p] + 2 * (labB[p - 1] + labB[p + 1] + labB[p - w] + labB[p + w])
						+ (labB[p - w - 1] + labB[p - w + 1] + labB[p + w - 1] + labB[p + w + 1])) / 16;
				}
			}
		}

		const loInkL = sampleL[Math.max(0, Math.floor(sampleL.length * 0.02))] || 0.15;
		const inkDark = new Float32Array(total);
		const darkCut = lerp(0.32, 0.18, detailLevel);
		const rawDark = new Uint8Array(total);
		let darkR = 0, darkG = 0, darkB = 0, darkCnt = 0;
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			const span = Math.max(0.15, envL[p] - loInkL);
			const d = Math.max(0, Math.min(1, (envL[p] - labL[p] - 0.025) / span));
			inkDark[p] = d;
			if (d >= darkCut) {
				rawDark[p] = 1;
				if (d >= 0.55) { darkR += linR[p]; darkG += linG[p]; darkB += linB[p]; darkCnt++; }
			}
		}
		const detectedInkHex = strokeOverride || (darkCnt > 16 && p98ChromaSpread < 0.035
			? rgbToHex(linToSrgbByte(darkR / darkCnt), linToSrgbByte(darkG / darkCnt), linToSrgbByte(darkB / darkCnt))
			: '#181818');

		const dt3 = new Int32Array(total);
		const INF_DT = 30000;
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const p = y * w + x;
				if (!rawDark[p]) { dt3[p] = 0; continue; }
				if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { dt3[p] = 3; continue; }
				let m = INF_DT;
				if (dt3[p - 1] + 3 < m) m = dt3[p - 1] + 3;
				if (dt3[p - w] + 3 < m) m = dt3[p - w] + 3;
				if (dt3[p - w - 1] + 4 < m) m = dt3[p - w - 1] + 4;
				if (dt3[p - w + 1] + 4 < m) m = dt3[p - w + 1] + 4;
				dt3[p] = m;
			}
		}
		for (let y = h - 1; y >= 0; y--) {
			for (let x = w - 1; x >= 0; x--) {
				const p = y * w + x;
				if (!dt3[p] || x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
				let m = dt3[p];
				if (dt3[p + 1] + 3 < m) m = dt3[p + 1] + 3;
				if (dt3[p + w] + 3 < m) m = dt3[p + w] + 3;
				if (dt3[p + w + 1] + 4 < m) m = dt3[p + w + 1] + 4;
				if (dt3[p + w - 1] + 4 < m) m = dt3[p + w - 1] + 4;
				dt3[p] = m;
			}
		}

		const maxHalfW = Math.max(5, Math.min(9, Math.round(Math.min(w, h) / 64)));
		const maxDt3 = maxHalfW * 3;
		const isNarrowStroke = new Uint8Array(total);
		const visitedDark = new Uint8Array(total);
		const bfsStack = new Int32Array(total);
		for (let s = 0; s < total; s++) {
			if (!rawDark[s] || visitedDark[s]) continue;
			let sp = 0, peakDt3 = 0, sumDt3 = 0;
			const compPx = [];
			visitedDark[s] = 1; bfsStack[sp++] = s;
			while (sp > 0) {
				const p = bfsStack[--sp], x = p % w, y = (p - x) / w;
				compPx.push(p);
				sumDt3 += dt3[p];
				if (dt3[p] > peakDt3) peakDt3 = dt3[p];
				for (let dy = -1; dy <= 1; dy++) {
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
							const q = ny * w + nx;
							if (rawDark[q] && !visitedDark[q]) { visitedDark[q] = 1; bfsStack[sp++] = q; }
						}
					}
				}
			}
			const meanHalfW = (sumDt3 / compPx.length) / 3;
			if (peakDt3 <= maxDt3 && meanHalfW <= 4.5) {
				for (const p of compPx) isNarrowStroke[p] = 1;
			}
		}

		report(0.28);

		const gradMag = new Float32Array(total);
		const gradCos = new Float32Array(total);
		const gradSin = new Float32Array(total);
		const gradSamples = [];
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				const o0 = opaque[p - 1], o1 = opaque[p + 1], o2 = opaque[p - w], o3 = opaque[p + w];
				if (opaque[p] && (!o0 || !o1 || !o2 || !o3)) {
					gradMag[p] = 0.65;
					const ax = o1 - o0, ay = o3 - o2, al = Math.hypot(ax, ay) || 1;
					gradCos[p] = ax / al; gradSin[p] = ay / al;
					continue;
				}
				if (!opaque[p]) continue;
				const gxL = (sL[p - w + 1] + 2 * sL[p + 1] + sL[p + w + 1]) - (sL[p - w - 1] + 2 * sL[p - 1] + sL[p + w - 1]);
				const gyL = (sL[p + w - 1] + 2 * sL[p + w] + sL[p + w + 1]) - (sL[p - w - 1] + 2 * sL[p - w] + sL[p - w + 1]);
				const gxA = (sA[p - w + 1] + 2 * sA[p + 1] + sA[p + w + 1]) - (sA[p - w - 1] + 2 * sA[p - 1] + sA[p + w - 1]);
				const gyA = (sA[p + w - 1] + 2 * sA[p + w] + sA[p + w + 1]) - (sA[p - w - 1] + 2 * sA[p - w] + sA[p - w + 1]);
				const gxB = (sB[p - w + 1] + 2 * sB[p + 1] + sB[p + w + 1]) - (sB[p - w - 1] + 2 * sB[p - 1] + sB[p + w - 1]);
				const gyB = (sB[p + w - 1] + 2 * sB[p + w] + sB[p + w + 1]) - (sB[p - w - 1] + 2 * sB[p - w] + sB[p - w + 1]);
				const mag = Math.sqrt(gxL * gxL + gyL * gyL + 1.6 * (gxA * gxA + gyA * gyA + gxB * gxB + gyB * gyB)) * 0.25;
				gradMag[p] = mag;
				const mL2 = gxL * gxL + gyL * gyL, mA2 = gxA * gxA + gyA * gyA, mB2 = gxB * gxB + gyB * gyB;
				const dx = mL2 >= mA2 && mL2 >= mB2 ? gxL : mA2 >= mB2 ? gxA : gxB;
				const dy = mL2 >= mA2 && mL2 >= mB2 ? gyL : mA2 >= mB2 ? gyA : gyB;
				const dl = Math.hypot(dx, dy) || 1;
				gradCos[p] = dx / dl; gradSin[p] = dy / dl;
				if (((x + y) & 3) === 0 && mag > 0.015) gradSamples.push(mag);
			}
		}
		gradSamples.sort((a, b) => a - b);
		const p85Grad = gradSamples[Math.floor(gradSamples.length * 0.85)] || 0.08;
		const hiEdge = Math.max(0.032, Math.min(0.16, p85Grad * lerp(1.35, 0.72, detailLevel)));
		const loEdge = hiEdge * 0.48;

		const nearNarrow = new Uint8Array(total);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				if (!isNarrowStroke[y * w + x]) continue;
				for (let dy = -2; dy <= 2; dy++) {
					const ny = y + dy;
					if (ny < 0 || ny >= h) continue;
					for (let dx = -2; dx <= 2; dx++) {
						const nx = x + dx;
						if (nx >= 0 && nx < w) nearNarrow[ny * w + nx] = 1;
					}
				}
			}
		}

		const nms = new Float32Array(total);
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (nearNarrow[p]) continue;
				const m = gradMag[p];
				if (m < loEdge) continue;
				const cx = Math.round(gradCos[p]), sy = Math.round(gradSin[p]);
				const m1 = gradMag[(y + sy) * w + (x + cx)];
				const m2 = gradMag[(y - sy) * w + (x - cx)];
				if (m >= m1 && m > m2) nms[p] = m;
			}
		}

		const edgeMask = new Uint8Array(total);
		let esp = 0;
		for (let p = 0; p < total; p++) {
			if (nms[p] >= hiEdge) { edgeMask[p] = 1; bfsStack[esp++] = p; }
		}
		while (esp > 0) {
			const p = bfsStack[--esp], x = p % w, y = (p - x) / w;
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx > 0 && nx < w - 1 && ny > 0 && ny < h - 1) {
						const q = ny * w + nx;
						if (!edgeMask[q] && nms[q] >= loEdge) { edgeMask[q] = 1; bfsStack[esp++] = q; }
					}
				}
			}
		}

		const skel = new Uint8Array(total);
		for (let p = 0; p < total; p++) {
			if (isNarrowStroke[p] || edgeMask[p]) skel[p] = 1;
		}
		for (let x = 0; x < w; x++) {
			if (skel[x]) { skel[w + x] = 1; skel[x] = 0; }
			if (skel[(h - 1) * w + x]) { skel[(h - 2) * w + x] = 1; skel[(h - 1) * w + x] = 0; }
		}
		for (let y = 0; y < h; y++) {
			if (skel[y * w]) { skel[y * w + 1] = 1; skel[y * w] = 0; }
			if (skel[y * w + w - 1]) { skel[y * w + w - 2] = 1; skel[y * w + w - 1] = 0; }
		}

		report(0.48);

		const toClear = new Int32Array(total);
		for (let iter = 0; iter < 32; iter++) {
			let changed = 0;
			for (let pass = 0; pass < 2; pass++) {
				let nClear = 0;
				for (let y = 1; y < h - 1; y++) {
					const row = y * w;
					for (let x = 1; x < w - 1; x++) {
						const p = row + x;
						if (!skel[p]) continue;
						const p2 = skel[p - w], p3 = skel[p - w + 1], p4 = skel[p + 1], p5 = skel[p + w + 1];
						const p6 = skel[p + w], p7 = skel[p + w - 1], p8 = skel[p - 1], p9 = skel[p - w - 1];
						const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
						if (B < 2 || B > 6) continue;
						const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6)
							+ (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
						if (A !== 1) continue;
						if (pass === 0) {
							if ((p2 * p4 * p6) !== 0 || (p4 * p6 * p8) !== 0) continue;
						} else {
							if ((p2 * p4 * p8) !== 0 || (p2 * p6 * p8) !== 0) continue;
						}
						toClear[nClear++] = p;
					}
				}
				for (let i = 0; i < nClear; i++) skel[toClear[i]] = 0;
				changed += nClear;
			}
			if (!changed) break;
		}

		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (!skel[p]) continue;
				const n = skel[p - w], s = skel[p + w], e = skel[p + 1], wst = skel[p - 1];
				const ne = skel[p - w + 1], nw = skel[p - w - 1], se = skel[p + w + 1], sw = skel[p + w - 1];
				if ((n && e && !nw && !sw && !s && !wst && !se) ||
					(n && wst && !ne && !se && !s && !e && !sw) ||
					(s && e && !nw && !sw && !n && !wst && !ne) ||
					(s && wst && !ne && !se && !n && !e && !nw)) {
					skel[p] = 0;
				}
			}
		}

		const NBR8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
		const deg8 = p => {
			let d = 0;
			for (const [dx, dy] of NBR8) if (skel[p + dy * w + dx]) d++;
			return d;
		};

		const spurMax = Math.round(lerp(7, 3, detailLevel));
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const start = y * w + x;
				if (!skel[start] || deg8(start) !== 1) continue;
				const path = [start];
				let prev = -1, cur = start, hitJunction = false;
				while (path.length <= spurMax) {
					let nxt = -1, d = 0;
					for (const [dx, dy] of NBR8) {
						const q = cur + dy * w + dx;
						if (skel[q]) { d++; if (q !== prev) nxt = q; }
					}
					if (d >= 3) { hitJunction = true; break; }
					if (nxt < 0 || d !== 2) break;
					path.push(nxt);
					prev = cur; cur = nxt;
				}
				if (hitJunction && path.length <= spurMax) {
					for (const q of path) skel[q] = 0;
				}
			}
		}

		report(0.68);

		const localWidth = new Float32Array(total);
		const p95Grad = gradSamples[Math.min(gradSamples.length - 1, Math.floor(gradSamples.length * 0.95))] || 0.12;
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (!skel[p]) continue;
				if (isNarrowStroke[p]) {
					const rad = Math.min(maxHalfW + 1, Math.max(2, Math.ceil(dt3[p] / 3) + 1));
					let sumH = inkDark[p], sumV = inkDark[p], sumD1 = inkDark[p], sumD2 = inkDark[p];
					for (let r = 1; r <= rad; r++) {
						if (x - r >= 0) sumH += inkDark[p - r];
						if (x + r < w) sumH += inkDark[p + r];
						if (y - r >= 0) sumV += inkDark[p - r * w];
						if (y + r < h) sumV += inkDark[p + r * w];
						if (x - r >= 0 && y - r >= 0) sumD1 += inkDark[p - r * w - r] * Math.SQRT2;
						if (x + r < w && y + r < h) sumD1 += inkDark[p + r * w + r] * Math.SQRT2;
						if (x + r < w && y - r >= 0) sumD2 += inkDark[p - r * w + r] * Math.SQRT2;
						if (x - r >= 0 && y + r < h) sumD2 += inkDark[p + r * w - r] * Math.SQRT2;
					}
					const intW = Math.min(sumH, sumV, sumD1 - inkDark[p] * (Math.SQRT2 - 1), sumD2 - inkDark[p] * (Math.SQRT2 - 1));
					const dtW = Math.max(0.8, (dt3[p] / 3) * 2 - 0.35);
					localWidth[p] = Math.max(0.75, Math.min(maxHalfW * 2, 0.55 * intW + 0.45 * dtW));
				} else {
					const strength = Math.min(1, gradMag[p] / Math.max(0.04, p95Grad));
					localWidth[p] = 0.85 + 1.45 * (strength ** 0.75);
				}
			}
		}

		const degree = new Uint8Array(total);
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (skel[p]) degree[p] = deg8(p);
			}
		}

		const visitedEdge = new Set();
		const edgeId = (a, b) => a < b ? a * total + b : b * total + a;
		const rawChains = [];

		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const start = y * w + x;
				if (!skel[start] || degree[start] === 2) continue;
				if (degree[start] === 0) continue;
				for (const [dx, dy] of NBR8) {
					const nxt = start + dy * w + dx;
					if (!skel[nxt]) continue;
					const eid = edgeId(start, nxt);
					if (visitedEdge.has(eid)) continue;
					visitedEdge.add(eid);
					const chain = [start, nxt];
					let prev = start, cur = nxt;
					while (degree[cur] === 2) {
						let step = -1;
						for (const [qx, qy] of NBR8) {
							const q = cur + qy * w + qx;
							if (skel[q] && q !== prev && !visitedEdge.has(edgeId(cur, q))) { step = q; break; }
						}
						if (step < 0) break;
						visitedEdge.add(edgeId(cur, step));
						chain.push(step);
						prev = cur; cur = step;
					}
					rawChains.push({px: chain, closed: chain.length >= 4 && chain[0] === chain[chain.length - 1]});
				}
			}
		}
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const start = y * w + x;
				if (!skel[start] || degree[start] !== 2) continue;
				let firstNbr = -1;
				for (const [dx, dy] of NBR8) {
					const q = start + dy * w + dx;
					if (skel[q] && !visitedEdge.has(edgeId(start, q))) { firstNbr = q; break; }
				}
				if (firstNbr < 0) continue;
				visitedEdge.add(edgeId(start, firstNbr));
				const chain = [start, firstNbr];
				let prev = start, cur = firstNbr;
				while (cur !== start) {
					let step = -1;
					for (const [qx, qy] of NBR8) {
						const q = cur + qy * w + qx;
						if (skel[q] && q !== prev && !visitedEdge.has(edgeId(cur, q))) { step = q; break; }
					}
					if (step < 0) break;
					visitedEdge.add(edgeId(cur, step));
					chain.push(step);
					prev = cur; cur = step;
				}
				const closed = Math.hypot((cur % w) - (start % w), ((cur / w) | 0) - ((start / w) | 0)) <= 1.5;
				rawChains.push({px: chain, closed});
			}
		}

		const active = rawChains.map((c, idx) => ({id: idx, px: c.px, closed: c.closed, dead: false}));
		const nodeMap = new Map();
		const addEnd = (node, cid) => {
			if (degree[node] < 3) return;
			if (!nodeMap.has(node)) nodeMap.set(node, new Set());
			nodeMap.get(node).add(cid);
		};
		for (const c of active) {
			if (!c.closed && c.px.length >= 2) {
				addEnd(c.px[0], c.id);
				addEnd(c.px[c.px.length - 1], c.id);
			}
		}
		const endVec = (px, atStart) => {
			const p0 = atStart ? px[0] : px[px.length - 1];
			const k = Math.min(px.length - 1, 4);
			const p1 = atStart ? px[k] : px[px.length - 1 - k];
			return unit2([(p1 % w) - (p0 % w), ((p1 / w) | 0) - ((p0 / w) | 0)]);
		};
		for (const [node, set] of nodeMap) {
			while (set.size >= 2) {
				const ids = [...set].filter(id => !active[id].dead && !active[id].closed);
				let bestPair = null, bestDot = -0.68;
				for (let i = 0; i < ids.length; i++) {
					for (let j = i + 1; j < ids.length; j++) {
						const ca = active[ids[i]], cb = active[ids[j]];
						if (ca.id === cb.id) continue;
						const aStart = ca.px[0] === node, bStart = cb.px[0] === node;
						if (!aStart && ca.px[ca.px.length - 1] !== node) continue;
						if (!bStart && cb.px[cb.px.length - 1] !== node) continue;
						const va = endVec(ca.px, aStart), vb = endVec(cb.px, bStart);
						const d = dot2(va, vb);
						const wa = localWidth[ca.px[aStart ? Math.min(1, ca.px.length - 1) : Math.max(0, ca.px.length - 2)]] || 1.5;
						const wb = localWidth[cb.px[bStart ? Math.min(1, cb.px.length - 1) : Math.max(0, cb.px.length - 2)]] || 1.5;
						if (Math.max(wa, wb) / Math.max(0.5, Math.min(wa, wb)) > 1.75) continue;
						if (d < bestDot) { bestDot = d; bestPair = [ca, cb, aStart, bStart]; }
					}
				}
				if (!bestPair) break;
				const [ca, cb, aStart, bStart] = bestPair;
				const partA = aStart ? ca.px.slice().reverse() : ca.px;
				const partB = bStart ? cb.px.slice(1) : cb.px.slice(0, -1).reverse();
				const merged = partA.concat(partB);
				const closedNow = merged.length >= 6 && merged[0] === merged[merged.length - 1];
				ca.px = merged;
				ca.closed = closedNow;
				cb.dead = true;
				set.delete(ca.id);
				set.delete(cb.id);
				if (!closedNow) {
					addEnd(ca.px[0], ca.id);
					addEnd(ca.px[ca.px.length - 1], ca.id);
				}
			}
		}

		report(0.84);

		const minPixels = Math.max(3, Math.round(lerp(9, 3, detailLevel)));
		const strokeTol = lerp(0.85, 0.26, detailLevel);

		for (const c of active) {
			if (c.dead || c.px.length < minPixels) continue;
			const n = c.px.length;
			const pts = new Array(n);
			const widths = new Float32Array(n);
			for (let i = 0; i < n; i++) {
				const p = c.px[i];
				pts[i] = [(p % w) + 0.5, ((p / w) | 0) + 0.5];
				widths[i] = localWidth[p] || 1.4;
			}
			if (n >= 4) {
				const swArr = new Float32Array(widths);
				for (let i = 1; i < n - 1; i++) widths[i] = 0.25 * swArr[i - 1] + 0.5 * swArr[i] + 0.25 * swArr[i + 1];
			}

			const segments = [];
			if (c.closed) {
				let sumW = 0;
				for (let i = 0; i < n; i++) sumW += widths[i];
				segments.push({pts, closed: true, width: sumW / n});
			} else {
				let segStart = 0, runSum = widths[0], runCnt = 1;
				for (let i = 1; i < n; i++) {
					const meanW = runSum / runCnt;
					if (runCnt >= 5 && n - i >= 4 && Math.abs(widths[i] - meanW) > Math.max(0.8, 0.38 * meanW)) {
						segments.push({pts: pts.slice(segStart, i + 1), closed: false, width: meanW});
						segStart = i;
						runSum = widths[i];
						runCnt = 1;
					} else {
						runSum += widths[i];
						runCnt++;
					}
				}
				segments.push({pts: pts.slice(segStart), closed: false, width: runSum / runCnt});
			}

			for (const seg of segments) {
				if (seg.pts.length < 2) continue;
				const sw = Math.max(0.65, Math.min(32, Math.round(seg.width * 20) / 20));
				let svgD = '', drawPts = [];
				if (seg.closed && seg.pts.length >= 6) {
					const ring = seg.pts[0][0] === seg.pts[seg.pts.length - 1][0] && seg.pts[0][1] === seg.pts[seg.pts.length - 1][1]
						? seg.pts.slice(0, -1)
						: seg.pts;
					const fitted = fitRingCurves(ring, strokeTol);
					svgD = curvesToOpenSvgPath(fitted.curves, true);
					drawPts = sampleCurvesPolyline(fitted.curves, true, 1.8);
				} else {
					const curves = fitOpenChainCurves(seg.pts, strokeTol);
					svgD = curvesToOpenSvgPath(curves, false);
					drawPts = sampleCurvesPolyline(curves, false, 1.8);
				}
				if (!svgD || drawPts.length < 2) continue;
				svgElements.push(`<path d="${svgD}" fill="none" stroke="${detectedInkHex}" stroke-width="${fmt(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`);
				drawShapes.push({
					recognized: 'ink',
					ink: detectedInkHex,
					cut: true,
					cutWidth: sw,
					pts: drawPts.slice(0, 4096),
				});
			}
		}

		report(1);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'line-art'}};
	}

	if (mode === 'bw') {
		const inkHex = typeof rawOptions.color === 'string' && /^#[0-9a-f]{6}$/i.test(rawOptions.color.trim())
			? rawOptions.color.trim().toLowerCase()
			: '#000000';

		let borderSumL = 0, borderSqL = 0, borderCnt = 0;
		for (let x = 0; x < w; x++) {
			if (opaque[x]) { borderSumL += labL[x]; borderSqL += labL[x] * labL[x]; borderCnt++; }
			const b = (h - 1) * w + x;
			if (opaque[b]) { borderSumL += labL[b]; borderSqL += labL[b] * labL[b]; borderCnt++; }
		}
		for (let y = 1; y < h - 1; y++) {
			const l = y * w, r = y * w + w - 1;
			if (opaque[l]) { borderSumL += labL[l]; borderSqL += labL[l] * labL[l]; borderCnt++; }
			if (opaque[r]) { borderSumL += labL[r]; borderSqL += labL[r] * labL[r]; borderCnt++; }
		}
		const borderMeanL = borderCnt > 0 ? borderSumL / borderCnt : 0.95;
		const borderStdL = borderCnt > 1 ? Math.sqrt(Math.max(0, borderSqL / borderCnt - borderMeanL * borderMeanL)) : 0;
		const invertPolarity = opaqueCount > total * 0.96 && borderMeanL < 0.25 && borderStdL < 0.08;

		const tone = new Float32Array(total);
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) { tone[p] = 0; continue; }
			tone[p] = invertPolarity ? labL[p] : (1 - labL[p]);
		}

		const wideR = Math.max(18, Math.min(64, Math.round(Math.min(w, h) / 10)));
		const bgPass1 = boxBlurFloat(tone, wideR);
		const bgLow = new Float32Array(total);
		for (let p = 0; p < total; p++) bgLow[p] = Math.min(tone[p], bgPass1[p]);
		const bgFloor = boxBlurFloat(bgLow, Math.max(8, wideR >> 1));

		const hist = new Float64Array(256);
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			hist[Math.max(0, Math.min(255, Math.round(tone[p] * 255)))]++;
		}
		let sumAll = 0;
		for (let i = 0; i < 256; i++) sumAll += i * hist[i];
		let wB = 0, sumB = 0, maxBetween = -1, otsuBin = 128;
		for (let i = 0; i < 256; i++) {
			wB += hist[i];
			if (wB === 0) continue;
			const wF = opaqueCount - wB;
			if (wF === 0) break;
			sumB += i * hist[i];
			const mB = sumB / wB, mF = (sumAll - sumB) / wF;
			const between = wB * wF * (mB - mF) * (mB - mF);
			if (between > maxBetween) { maxBetween = between; otsuBin = i; }
		}
		const globalMean = sumAll / Math.max(1, opaqueCount);
		let totalVar = 0;
		for (let i = 0; i < 256; i++) totalVar += hist[i] * ((i - globalMean) ** 2);
		const separability = totalVar > 0 ? (maxBetween / Math.max(1, opaqueCount * opaqueCount)) / (totalVar / Math.max(1, opaqueCount)) : 0;
		const otsuT = (otsuBin + 0.5) / 255;

		const isDocumentLike = p98ChromaSpread < 0.035 || (borderMeanL > 0.82 && separability < 0.62);
		const detailBias = lerp(0.045, -0.025, detailLevel);

		report(0.35);

		const W = w + 2, H = h + 2;
		const field = new Float32Array(W * H);
		const p98Tone = 1 - p02L;
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const p = y * w + x;
				if (!opaque[p]) continue;
				const alphaCov = (rgba[p * 4 + 3] - 96) / 159;
				if (opaqueCount < total * 0.96 && borderCnt === 0) {
					field[(y + 1) * W + (x + 1)] = alphaCov;
					continue;
				}
				const localSpan = Math.max(0.16, p98Tone - bgFloor[p]);
				const localSignal = (tone[p] - bgFloor[p]) / localSpan;
				let diff;
				if (isDocumentLike) {
					const localThresh = Math.max(0.16, Math.min(0.48, 0.30 + detailBias));
					diff = localSignal - localThresh;
				} else {
					const hybridT = Math.max(0.18, Math.min(0.82, otsuT + detailBias));
					const globalDiff = tone[p] - hybridT;
					const localDiff = localSignal - (0.38 + detailBias);
					diff = 0.68 * globalDiff + 0.32 * localDiff;
				}
				const cov = Math.max(0, Math.min(1, 0.5 + diff * 4.5));
				field[(y + 1) * W + (x + 1)] = cov * Math.min(1, rgba[p * 4 + 3] / 128);
			}
		}

		report(0.62);

		const minArea = lerp(12.0, 0.85, detailLevel);
		const rawRings = extractContours(field, w, h, 0, 0, 0.5)
			.filter(r => Math.abs(ringSignedArea(r)) >= minArea);

		if (rawRings.length) {
			const tol = lerp(0.85, 0.18, detailLevel);
			if (rawRings.length === 1) {
				const fitted = fitRingCurves(rawRings[0], tol);
				const prim = recognizePrimitive(fitted.ring, fitted.corners);
				let minX = w, minY = h, maxX = 0, maxY = 0;
				for (const [rx, ry] of rawRings[0]) {
					if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
					if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
				}
				if (fitted.curves.length) emitShapeRecord(prim, [fitted.curves], inkHex, null, [minX, minY, maxX, maxY]);
			} else {
				const items = rawRings.map(ring => {
					const sArea = ringSignedArea(ring);
					let minX = w, minY = h, maxX = 0, maxY = 0;
					for (const [rx, ry] of ring) {
						if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
						if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
					}
					return {ring, area: Math.abs(sArea), isHole: sArea < 0, bbox: [minX, minY, maxX, maxY], children: []};
				});
				const ptInRing = (pt, ring) => {
					let inside = false;
					for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
						const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
						if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
					}
					return inside;
				};
				const outers = items.filter(it => !it.isHole).sort((a, b) => a.area - b.area);
				const holes = items.filter(it => it.isHole);
				for (const hole of holes) {
					const probe = hole.ring[0];
					for (const outer of outers) {
						if (outer.area <= hole.area) continue;
						if (probe[0] < outer.bbox[0] || probe[0] > outer.bbox[2] || probe[1] < outer.bbox[1] || probe[1] > outer.bbox[3]) continue;
						if (ptInRing(probe, outer.ring)) { outer.children.push(hole); break; }
					}
				}
				outers.sort((a, b) => b.area - a.area);
				const overflowSubpaths = [];
				const overflowBbox = [w, h, 0, 0];
				for (let idx = 0; idx < outers.length; idx++) {
					const outer = outers[idx];
					const fittedOuter = fitRingCurves(outer.ring, tol);
					if (!fittedOuter.curves.length) continue;
					if (!outer.children.length && idx < 64) {
						const prim = recognizePrimitive(fittedOuter.ring, fittedOuter.corners);
						if (prim) {
							emitShapeRecord(prim, [fittedOuter.curves], inkHex, null, outer.bbox);
							continue;
						}
					}
					const sub = [fittedOuter.curves];
					const bbox = outer.bbox.slice();
					for (const ch of outer.children) {
						const fittedHole = fitRingCurves(ch.ring, tol);
						if (fittedHole.curves.length) sub.push(fittedHole.curves);
					}
					if (outers.length > 96 && outer.area < 64 && idx >= 48) {
						for (const sp of sub) overflowSubpaths.push(sp);
						if (bbox[0] < overflowBbox[0]) overflowBbox[0] = bbox[0];
						if (bbox[1] < overflowBbox[1]) overflowBbox[1] = bbox[1];
						if (bbox[2] > overflowBbox[2]) overflowBbox[2] = bbox[2];
						if (bbox[3] > overflowBbox[3]) overflowBbox[3] = bbox[3];
					} else {
						emitShapeRecord(null, sub, inkHex, null, bbox);
					}
				}
				if (overflowSubpaths.length) emitShapeRecord(null, overflowSubpaths, inkHex, null, overflowBbox);
			}
		}

		report(1);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'bw'}};
	}

	if (mode === 'coloring') {
		const lineHex = typeof rawOptions.color === 'string' && /^#[0-9a-f]{6}$/i.test(rawOptions.color.trim())
			? rawOptions.color.trim().toLowerCase()
			: '#181818';
		const strokeW = Math.round(lerp(2.2, 1.55, detailLevel) * 20) / 20;
		const strokeTol = lerp(0.95, 0.30, detailLevel);

		const isMonochromeDrawing = p98ChromaSpread < 0.032 && p98AbsChroma < 0.065 && p98L - p02L > 0.24;
		if (isMonochromeDrawing) {
			const envR = Math.max(14, Math.min(48, Math.floor(Math.min(w, h) / 12)));
			const b1 = boxBlurFloat(labL, envR);
			const lift = new Float32Array(total);
			for (let p = 0; p < total; p++) lift[p] = Math.max(labL[p], b1[p]);
			const envL = boxBlurFloat(lift, Math.max(7, envR >> 1));
			const loL = sampleL[Math.max(0, Math.floor(sampleL.length * 0.02))] || 0.15;

			const cut = lerp(0.32, 0.19, detailLevel);
			const mask = new Uint8Array(total);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (!opaque[p]) continue;
					const d = (envL[p] - labL[p] - 0.026) / Math.max(0.15, envL[p] - loL);
					if (d >= cut) mask[p] = 1;
				}
			}
			const dilated = new Uint8Array(total);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (mask[p] || mask[p - 1] || mask[p + 1] || mask[p - w] || mask[p + w]) dilated[p] = 1;
				}
			}
			const skel = new Uint8Array(total);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (dilated[p] && (mask[p] || (dilated[p - 1] && dilated[p + 1]) || (dilated[p - w] && dilated[p + w]))) skel[p] = 1;
				}
			}
			report(0.45);
			const toClear = new Int32Array(total);
			for (let iter = 0; iter < 28; iter++) {
				let changed = 0;
				for (let pass = 0; pass < 2; pass++) {
					let nClear = 0;
					for (let y = 1; y < h - 1; y++) {
						for (let x = 1; x < w - 1; x++) {
							const p = y * w + x;
							if (!skel[p]) continue;
							const p2 = skel[p - w], p3 = skel[p - w + 1], p4 = skel[p + 1], p5 = skel[p + w + 1];
							const p6 = skel[p + w], p7 = skel[p + w - 1], p8 = skel[p - 1], p9 = skel[p - w - 1];
							const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
							if (B < 2 || B > 6) continue;
							const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6)
								+ (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
							if (A !== 1) continue;
							if (pass === 0 ? ((p2 * p4 * p6) !== 0 || (p4 * p6 * p8) !== 0) : ((p2 * p4 * p8) !== 0 || (p2 * p6 * p8) !== 0)) continue;
							toClear[nClear++] = p;
						}
					}
					for (let i = 0; i < nClear; i++) skel[toClear[i]] = 0;
					changed += nClear;
				}
				if (!changed) break;
			}
			const NBR8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
			const deg = new Uint8Array(total);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (!skel[p]) continue;
					let d = 0;
					for (const [dx, dy] of NBR8) if (skel[p + dy * w + dx]) d++;
					deg[p] = d;
				}
			}
			const seen = new Set();
			const eid = (a, b) => a < b ? a * total + b : b * total + a;
			const monoChains = [];
			const pushMono = (chain, closed) => { monoChains.push({id: monoChains.length, px: chain, closed, dead: false}); };
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const s = y * w + x;
					if (!skel[s] || deg[s] === 2 || deg[s] === 0) continue;
					for (const [dx, dy] of NBR8) {
						const nxt = s + dy * w + dx;
						if (!skel[nxt] || seen.has(eid(s, nxt))) continue;
						seen.add(eid(s, nxt));
						const chain = [s, nxt];
						let prev = s, cur = nxt;
						while (deg[cur] === 2) {
							let step = -1;
							for (const [qx, qy] of NBR8) {
								const q = cur + qy * w + qx;
								if (skel[q] && q !== prev && !seen.has(eid(cur, q))) { step = q; break; }
							}
							if (step < 0) break;
							seen.add(eid(cur, step));
							chain.push(step); prev = cur; cur = step;
						}
						pushMono(chain, chain.length >= 5 && chain[0] === chain[chain.length - 1]);
					}
				}
			}
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const s = y * w + x;
					if (!skel[s] || deg[s] !== 2) continue;
					let nxt = -1;
					for (const [dx, dy] of NBR8) {
						const q = s + dy * w + dx;
						if (skel[q] && !seen.has(eid(s, q))) { nxt = q; break; }
					}
					if (nxt < 0) continue;
					seen.add(eid(s, nxt));
					const chain = [s, nxt];
					let prev = s, cur = nxt;
					while (cur !== s) {
						let step = -1;
						for (const [qx, qy] of NBR8) {
							const q = cur + qy * w + qx;
							if (skel[q] && q !== prev && !seen.has(eid(cur, q))) { step = q; break; }
						}
						if (step < 0) break;
						seen.add(eid(cur, step));
						chain.push(step); prev = cur; cur = step;
					}
					pushMono(chain, Math.hypot((cur % w) - (s % w), ((cur / w) | 0) - ((s / w) | 0)) <= 1.5);
				}
			}
			const jMap = new Map();
			const regEnd = (node, cid) => {
				if (deg[node] < 3) return;
				if (!jMap.has(node)) jMap.set(node, new Set());
				jMap.get(node).add(cid);
			};
			for (const c of monoChains) if (!c.closed && c.px.length >= 2) { regEnd(c.px[0], c.id); regEnd(c.px[c.px.length - 1], c.id); }
			const dirAt = (px, atS) => {
				const p0 = atS ? px[0] : px[px.length - 1], k = Math.min(px.length - 1, 4), p1 = atS ? px[k] : px[px.length - 1 - k];
				return unit2([(p1 % w) - (p0 % w), ((p1 / w) | 0) - ((p0 / w) | 0)]);
			};
			for (const [node, set] of jMap) {
				while (set.size >= 2) {
					const ids = [...set].filter(i => !monoChains[i].dead && !monoChains[i].closed);
					let best = null, bestDot = -0.65;
					for (let i = 0; i < ids.length; i++) {
						for (let j = i + 1; j < ids.length; j++) {
							const ca = monoChains[ids[i]], cb = monoChains[ids[j]];
							const aS = ca.px[0] === node, bS = cb.px[0] === node;
							if (!aS && ca.px[ca.px.length - 1] !== node) continue;
							if (!bS && cb.px[cb.px.length - 1] !== node) continue;
							const d = dot2(dirAt(ca.px, aS), dirAt(cb.px, bS));
							if (d < bestDot) { bestDot = d; best = [ca, cb, aS, bS]; }
						}
					}
					if (!best) break;
					const [ca, cb, aS, bS] = best;
					const merged = (aS ? ca.px.slice().reverse() : ca.px).concat(bS ? cb.px.slice(1) : cb.px.slice(0, -1).reverse());
					ca.px = merged; ca.closed = merged.length >= 6 && merged[0] === merged[merged.length - 1]; cb.dead = true;
					set.delete(ca.id); set.delete(cb.id);
					if (!ca.closed) { regEnd(ca.px[0], ca.id); regEnd(ca.px[ca.px.length - 1], ca.id); }
				}
			}
			const minKeep = Math.round(lerp(18, 7, detailLevel));
			for (const c of monoChains) {
				if (c.dead || c.px.length < (c.closed ? 5 : minKeep)) continue;
				const pts = c.px.map(p => [(p % w) + 0.5, ((p / w) | 0) + 0.5]);
				let svgD = '', drawPts = [];
				if (c.closed && pts.length >= 6) {
					const ring = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1] ? pts.slice(0, -1) : pts;
					const fitted = fitRingCurves(ring, strokeTol);
					svgD = curvesToOpenSvgPath(fitted.curves, true);
					drawPts = sampleCurvesPolyline(fitted.curves, true, 1.8);
				} else {
					const curves = fitOpenChainCurves(pts, strokeTol);
					svgD = curvesToOpenSvgPath(curves, false);
					drawPts = sampleCurvesPolyline(curves, false, 1.8);
				}
				if (svgD && drawPts.length >= 2) {
					svgElements.push(`<path d="${svgD}" fill="none" stroke="${lineHex}" stroke-width="${fmt(strokeW)}" stroke-linecap="round" stroke-linejoin="round"/>`);
					drawShapes.push({recognized: 'ink', ink: lineHex, cut: true, cutWidth: strokeW, pts: drawPts.slice(0, 4096)});
				}
			}
			report(1);
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${svgElements.join('')}</svg>`;
			return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'coloring'}};
		}

		let cL = new Float32Array(labL), cA = new Float32Array(labA), cB = new Float32Array(labB);
		for (let pass = 0; pass < 1; pass++) {
			const nL = new Float32Array(cL), nA = new Float32Array(cA), nB = new Float32Array(cB);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (!opaque[p]) continue;
					let sL = cL[p], sA = cA[p], sB = cB[p], ws = 1;
					for (let dy = -1; dy <= 1; dy++) {
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const q = (y + dy) * w + (x + dx);
							if (!opaque[q]) continue;
							const d2 = (cL[q] - cL[p]) ** 2 + (cA[q] - cA[p]) ** 2 + (cB[q] - cB[p]) ** 2;
							if (d2 > 0.03) continue;
							const wt = 1 - d2 * 28;
							sL += cL[q] * wt; sA += cA[q] * wt; sB += cB[q] * wt; ws += wt;
						}
					}
					nL[p] = sL / ws; nA[p] = sA / ws; nB[p] = sB / ws;
				}
			}
			cL = nL; cA = nA; cB = nB;
		}

		const maxCells = Math.round(lerp(6, 12, detailLevel));
		const mergeCut = lerp(0.055, 0.030, detailLevel);
		const bMap = new Map();
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			const k = (Math.max(0, Math.min(31, (cL[p] * 31.99) | 0)) << 10)
				| (Math.max(0, Math.min(31, ((cA[p] + 0.4) * 39.99) | 0)) << 5)
				| Math.max(0, Math.min(31, ((cB[p] + 0.4) * 39.99) | 0));
			let row = bMap.get(k);
			if (!row) { row = {count: 0, L: 0, A: 0, B: 0}; bMap.set(k, row); }
			row.count++; row.L += cL[p]; row.A += cA[p]; row.B += cB[p];
		}
		const cBins = [...bMap.values()].map(r => {
			const inv = 1 / r.count, ch = Math.hypot(r.A * inv, r.B * inv);
			return {count: r.count, weight: (r.count ** 0.7) * (1 + 1.5 * ch), L: r.L * inv, A: r.A * inv, B: r.B * inv};
		}).sort((a, b) => b.count - a.count);
		const cents = cBins.length ? [{...cBins[0]}] : [];
		const md2 = new Float64Array(cBins.length).fill(Infinity);
		while (cents.length < maxCells && cents.length < cBins.length) {
			const last = cents[cents.length - 1];
			let best = -1, bestSc = -1;
			for (let i = 0; i < cBins.length; i++) {
				const d2 = (cBins[i].L - last.L) ** 2 + (cBins[i].A - last.A) ** 2 + (cBins[i].B - last.B) ** 2;
				if (d2 < md2[i]) md2[i] = d2;
				const sc = md2[i] * cBins[i].weight;
				if (sc > bestSc) { bestSc = sc; best = i; }
			}
			if (best < 0 || Math.sqrt(md2[best]) < mergeCut) break;
			cents.push({...cBins[best]});
		}
		for (let it = 0; it < 10 && cents.length > 1; it++) {
			const k = cents.length, sL = new Float64Array(k), sA = new Float64Array(k), sB = new Float64Array(k), sW = new Float64Array(k);
			for (const b of cBins) {
				let best = 0, bd = Infinity;
				for (let c = 0; c < k; c++) {
					const d = (b.L - cents[c].L) ** 2 + (b.A - cents[c].A) ** 2 + (b.B - cents[c].B) ** 2;
					if (d < bd) { bd = d; best = c; }
				}
				sL[best] += b.L * b.weight; sA[best] += b.A * b.weight; sB[best] += b.B * b.weight; sW[best] += b.weight;
			}
			for (let c = 0; c < k; c++) if (sW[c] > 0) cents[c] = {L: sL[c] / sW[c], A: sA[c] / sW[c], B: sB[c] / sW[c]};
		}

		const cellLb = new Int32Array(total).fill(-1);
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			let best = 0, bd = Infinity;
			for (let c = 0; c < cents.length; c++) {
				const d = (cL[p] - cents[c].L) ** 2 + (cA[p] - cents[c].A) ** 2 + (cB[p] - cents[c].B) ** 2;
				if (d < bd) { bd = d; best = c; }
			}
			cellLb[p] = best;
		}
		for (let pass = 0; pass < 2; pass++) {
			const nxt = new Int32Array(cellLb);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (cellLb[p] < 0) continue;
					const nbrs = [cellLb[p - 1], cellLb[p + 1], cellLb[p - w], cellLb[p + w]];
					let best = cellLb[p], bestE = Infinity;
					for (const cand of [cellLb[p], ...nbrs]) {
						if (cand < 0) continue;
						let e = (cL[p] - cents[cand].L) ** 2 + (cA[p] - cents[cand].A) ** 2 + (cB[p] - cents[cand].B) ** 2;
						for (const nb of nbrs) if (nb !== cand) e += 0.0035;
						if (e < bestE) { bestE = e; best = cand; }
					}
					nxt[p] = best;
				}
			}
			cellLb.set(nxt);
		}

		const minCellPx = Math.round(lerp(90, 18, detailLevel));
		const cidArr = new Int32Array(total).fill(-1);
		const cStack = new Int32Array(total);
		const cellComps = [];
		for (let s = 0; s < total; s++) {
			if (cellLb[s] < 0 || cidArr[s] >= 0) continue;
			const id = cellComps.length, lb = cellLb[s], px = [];
			let sp = 0;
			cidArr[s] = id; cStack[sp++] = s;
			while (sp > 0) {
				const p = cStack[--sp], x = p % w, y = (p - x) / w;
				px.push(p);
				if (x > 0 && cidArr[p - 1] < 0 && cellLb[p - 1] === lb) { cidArr[p - 1] = id; cStack[sp++] = p - 1; }
				if (x + 1 < w && cidArr[p + 1] < 0 && cellLb[p + 1] === lb) { cidArr[p + 1] = id; cStack[sp++] = p + 1; }
				if (y > 0 && cidArr[p - w] < 0 && cellLb[p - w] === lb) { cidArr[p - w] = id; cStack[sp++] = p - w; }
				if (y + 1 < h && cidArr[p + w] < 0 && cellLb[p + w] === lb) { cidArr[p + w] = id; cStack[sp++] = p + w; }
			}
			cellComps.push({id, lb, px});
		}
		for (const c of cellComps.filter(x => x.px.length < minCellPx).sort((a, b) => a.px.length - b.px.length)) {
			const counts = new Map();
			for (const p of c.px) {
				const x = p % w, y = (p - x) / w;
				for (const q of [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, y > 0 ? p - w : -1, y + 1 < h ? p + w : -1]) {
					if (q >= 0 && cidArr[q] !== c.id && cellLb[q] >= 0) counts.set(cellLb[q], (counts.get(cellLb[q]) || 0) + 1);
				}
			}
			let bestLb = -1, bestN = 0;
			for (const [lb, n] of counts) if (n > bestN) { bestN = n; bestLb = lb; }
			if (bestLb >= 0) for (const p of c.px) cellLb[p] = bestLb;
		}

		{
			const regId = new Int32Array(total).fill(-1);
			let regCount = 0;
			for (let s = 0; s < total; s++) {
				if (cellLb[s] < 0 || regId[s] >= 0) continue;
				const id = regCount++, lb = cellLb[s];
				let sp = 0;
				regId[s] = id; cStack[sp++] = s;
				while (sp > 0) {
					const p = cStack[--sp], x = p % w, y = (p - x) / w;
					if (x > 0 && regId[p - 1] < 0 && cellLb[p - 1] === lb) { regId[p - 1] = id; cStack[sp++] = p - 1; }
					if (x + 1 < w && regId[p + 1] < 0 && cellLb[p + 1] === lb) { regId[p + 1] = id; cStack[sp++] = p + 1; }
					if (y > 0 && regId[p - w] < 0 && cellLb[p - w] === lb) { regId[p - w] = id; cStack[sp++] = p - w; }
					if (y + 1 < h && regId[p + w] < 0 && cellLb[p + w] === lb) { regId[p + w] = id; cStack[sp++] = p + w; }
				}
			}
			const uf = Int32Array.from({length: regCount}, (_, i) => i);
			const findR = a => { while (uf[a] !== a) { uf[a] = uf[uf[a]]; a = uf[a]; } return a; };
			const eMap = new Map();
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < w; x++) {
					const p = y * w + x, ra = regId[p];
					if (ra < 0) continue;
					for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
						if (q < 0) continue;
						const rb = regId[q];
						if (rb < 0 || ra === rb) continue;
						const lo = Math.min(ra, rb), hi = Math.max(ra, rb), key = lo * regCount + hi;
						let rec = eMap.get(key);
						if (!rec) { rec = {a: lo, b: hi, len: 0, sum: 0, max: 0}; eMap.set(key, rec); }
						const st = Math.hypot(labL[p] - labL[q], labA[p] - labA[q], labB[p] - labB[q]);
						rec.len++; rec.sum += st; if (st > rec.max) rec.max = st;
					}
				}
			}
			for (const rec of eMap.values()) {
				if (rec.len >= 12 && (rec.sum / rec.len) < 0.017 && rec.max < 0.045) {
					const a = findR(rec.a), b = findR(rec.b);
					if (a !== b) uf[b] = a;
				}
			}
			for (let p = 0; p < total; p++) cellLb[p] = regId[p] >= 0 ? findR(regId[p]) : -1;
		}

		report(0.65);

		const GW = w + 1;
		const adj = new Map();
		const addCrack = (x0, y0, x1, y1) => {
			const u = y0 * GW + x0, v = y1 * GW + x1;
			if (!adj.has(u)) adj.set(u, []);
			if (!adj.has(v)) adj.set(v, []);
			adj.get(u).push(v);
			adj.get(v).push(u);
		};
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const a = cellLb[y * w + x];
				if (x + 1 < w) {
					const b = cellLb[y * w + x + 1];
					if (a !== b) addCrack(x + 1, y, x + 1, y + 1);
				}
				if (y + 1 < h) {
					const b = cellLb[(y + 1) * w + x];
					if (a !== b) addCrack(x, y + 1, x + 1, y + 1);
				}
				if (a >= 0) {
					if (x === 0 && opaqueCount < total) addCrack(0, y, 0, y + 1);
					if (x === w - 1 && opaqueCount < total) addCrack(w, y, w, y + 1);
					if (y === 0 && opaqueCount < total) addCrack(x, 0, x + 1, 0);
					if (y === h - 1 && opaqueCount < total) addCrack(x, h, x + 1, h);
				}
			}
		}

		const usedCrack = new Set();
		const crackKey = (u, v) => u < v ? u * (GW * (h + 2)) + v : v * (GW * (h + 2)) + u;
		const emitCrackChain = (verts, closed) => {
			if (verts.length < 4) return;
			const pts = verts.map(u => [u % GW, (u / GW) | 0]);
			let svgD = '', drawPts = [];
			if (closed && pts.length >= 6) {
				const ring = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1] ? pts.slice(0, -1) : pts;
				const fitted = fitRingCurves(ring, strokeTol);
				svgD = curvesToOpenSvgPath(fitted.curves, true);
				drawPts = sampleCurvesPolyline(fitted.curves, true, 1.8);
			} else {
				const curves = fitOpenChainCurves(pts, strokeTol);
				svgD = curvesToOpenSvgPath(curves, false);
				drawPts = sampleCurvesPolyline(curves, false, 1.8);
			}
			if (svgD && drawPts.length >= 2) {
				svgElements.push(`<path d="${svgD}" fill="none" stroke="${lineHex}" stroke-width="${fmt(strokeW)}" stroke-linecap="round" stroke-linejoin="round"/>`);
				drawShapes.push({recognized: 'ink', ink: lineHex, cut: true, cutWidth: strokeW, pts: drawPts.slice(0, 4096)});
			}
		};

		for (const [u, nbrs] of adj) {
			if (nbrs.length === 2) continue;
			for (const v of nbrs) {
				const ck = crackKey(u, v);
				if (usedCrack.has(ck)) continue;
				usedCrack.add(ck);
				const chain = [u, v];
				let prev = u, cur = v;
				while (adj.get(cur)?.length === 2) {
					const cn = adj.get(cur);
					const nxt = cn[0] === prev ? cn[1] : cn[0];
					const nk = crackKey(cur, nxt);
					if (usedCrack.has(nk)) break;
					usedCrack.add(nk);
					chain.push(nxt); prev = cur; cur = nxt;
				}
				emitCrackChain(chain, chain.length >= 5 && chain[0] === chain[chain.length - 1]);
			}
		}
		for (const [u, nbrs] of adj) {
			if (nbrs.length !== 2) continue;
			const first = nbrs.find(v => !usedCrack.has(crackKey(u, v)));
			if (first === undefined) continue;
			usedCrack.add(crackKey(u, first));
			const chain = [u, first];
			let prev = u, cur = first;
			while (cur !== u) {
				const cn = adj.get(cur) || [];
				const nxt = cn.find(v => v !== prev && !usedCrack.has(crackKey(cur, v)));
				if (nxt === undefined) {
					if (cn.includes(u) && chain.length >= 4 && !usedCrack.has(crackKey(cur, u))) {
						usedCrack.add(crackKey(cur, u));
						chain.push(u);
					}
					break;
				}
				usedCrack.add(crackKey(cur, nxt));
				chain.push(nxt); prev = cur; cur = nxt;
			}
			emitCrackChain(chain, chain[0] === chain[chain.length - 1]);
		}

		report(1);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'coloring'}};
	}

	if (mode === 'silhouette') {
		const fillHex = typeof rawOptions.color === 'string' && /^#[0-9a-f]{6}$/i.test(rawOptions.color.trim())
			? rawOptions.color.trim().toLowerCase()
			: '#121212';

		const fgMask = new Uint8Array(total);
		const bfs = new Int32Array(total);

		if (opaqueCount < total * 0.94) {
			for (let p = 0; p < total; p++) if (opaque[p]) fgMask[p] = 1;
		} else {
			const envR = Math.max(16, Math.min(56, Math.round(Math.min(w, h) / 10)));
			const b1 = boxBlurFloat(labL, envR);
			const lift = new Float32Array(total);
			for (let p = 0; p < total; p++) lift[p] = Math.max(labL[p], b1[p]);
			const envL = boxBlurFloat(lift, Math.max(8, envR >> 1));

			let topL = 0, topA = 0, topB = 0, topN = 0;
			let botL = 0, botA = 0, botB = 0, botN = 0;
			for (let x = 0; x < w; x++) {
				topL += labL[x]; topA += labA[x]; topB += labB[x]; topN++;
				const bp = (h - 1) * w + x;
				botL += labL[bp]; botA += labA[bp]; botB += labB[bp]; botN++;
			}
			topL /= topN; topA /= topN; topB /= topN;
			botL /= botN; botA /= botN; botB /= botN;
			let sideMinL = 1, sideMaxL = 0;
			for (let y = 0; y < h; y += 4) {
				const lv = 0.5 * (labL[y * w] + labL[y * w + w - 1]);
				if (lv < sideMinL) sideMinL = lv;
				if (lv > sideMaxL) sideMaxL = lv;
			}
			const topBotDiff = Math.hypot(topL - botL, topA - botA, topB - botB);
			const isHorizonScene = (topBotDiff > 0.13 || (sideMaxL - sideMinL) > 0.18) && p98ChromaSpread >= 0.032;

			const rawEdgeFg = new Uint8Array(total);
			if (isHorizonScene) {
				const smL = boxBlurFloat(labL, 2), smA = boxBlurFloat(labA, 2), smB = boxBlurFloat(labB, 2);
				const bgReach = new Uint8Array(total);
				let sp = 0;
				for (let y = 0; y < Math.min(3, h); y++) {
					for (let x = 0; x < w; x++) { const p = y * w + x; bgReach[p] = 1; bfs[sp++] = p; }
				}
				const maxStep = lerp(0.024, 0.016, detailLevel);
				while (sp > 0) {
					const p = bfs[--sp], x = p % w, y = (p - x) / w;
					for (const q of [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, y > 0 ? p - w : -1, y + 1 < h ? p + w : -1]) {
						if (q < 0 || bgReach[q]) continue;
						const qy = (q / w) | 0;
						if (qy > h * 0.76) continue;
						const stepD = Math.hypot(smL[q] - smL[p], smA[q] - smA[p], smB[q] - smB[p]);
						if (stepD < maxStep) {
							bgReach[q] = 1; bfs[sp++] = q;
						}
					}
				}
				for (let p = 0; p < total; p++) if (!bgReach[p]) fgMask[p] = 1;
			} else {
				let bA = 0, bB = 0, bL = 0, bN = 0;
				for (let x = 0; x < w; x++) {
					for (const p of [x, (h - 1) * w + x]) { bL += labL[p]; bA += labA[p]; bB += labB[p]; bN++; }
				}
				for (let y = 1; y < h - 1; y++) {
					for (const p of [y * w, y * w + w - 1]) { bL += labL[p]; bA += labA[p]; bB += labB[p]; bN++; }
				}
				bL /= bN; bA /= bN; bB /= bN;

				let cardL = bL, cardA = bA, cardB = bB, hasCardBg = false;
				{
					const qBins = new Map();
					for (let p = 0; p < total; p += 2) {
						const k = ((labL[p] * 20) | 0) * 1024 + (((labA[p] + 0.5) * 20) | 0) * 32 + (((labB[p] + 0.5) * 20) | 0);
						let r = qBins.get(k);
						if (!r) { r = {n: 0, L: 0, A: 0, B: 0}; qBins.set(k, r); }
						r.n++; r.L += labL[p]; r.A += labA[p]; r.B += labB[p];
					}
					let topBin = null;
					for (const r of qBins.values()) if (!topBin || r.n > topBin.n) topBin = r;
					if (topBin && topBin.n > (total >> 1) * 0.54) {
						cardL = topBin.L / topBin.n; cardA = topBin.A / topBin.n; cardB = topBin.B / topBin.n;
						if (Math.hypot(cardL - bL, cardA - bA, cardB - bB) > 0.015) hasCardBg = true;
					}
				}

				const colorThresh = lerp(0.085, 0.048, detailLevel);
				const darkThresh = lerp(0.11, 0.065, detailLevel);
				for (let p = 0; p < total; p++) {
					const localDark = envL[p] - labL[p];
					const chromaDist = Math.hypot(labA[p] - bA, labB[p] - bB);
					const globalDist = Math.hypot((labL[p] - bL) * 0.75, labA[p] - bA, labB[p] - bB);
					let isBg = (localDark < darkThresh && chromaDist < colorThresh * 0.75) || globalDist < colorThresh * 0.65;
					if (!isBg && hasCardBg) {
						const dCard = Math.hypot(labL[p] - cardL, labA[p] - cardA, labB[p] - cardB);
						if (dCard < 0.038) isBg = true;
					}
					if (!isBg) rawEdgeFg[p] = 1;
				}

				const marginX = Math.max(6, Math.round(w * 0.09)), marginY = Math.max(6, Math.round(h * 0.09));
				for (let y = 1; y < h - 1; y++) {
					if (y < marginY || y >= h - marginY) {
						let rowCount = 0;
						for (let x = 0; x < w; x++) rowCount += rawEdgeFg[y * w + x];
						if (rowCount > w * 0.72) {
							for (let x = 0; x < w; x++) {
								const p = y * w + x;
								if (rawEdgeFg[p] && y >= 4 && y + 4 < h && !rawEdgeFg[p - 4 * w] && !rawEdgeFg[p + 4 * w]) rawEdgeFg[p] = 0;
								if (y > 0 && rawEdgeFg[(y - 1) * w + x] === 0 && y + 3 < h && !rawEdgeFg[(y + 3) * w + x]) rawEdgeFg[p] = 0;
							}
						}
					}
				}
				for (let x = 1; x < w - 1; x++) {
					if (x < marginX || x >= w - marginX) {
						let colCount = 0;
						for (let y = 0; y < h; y++) colCount += rawEdgeFg[y * w + x];
						if (colCount > h * 0.72) {
							for (let y = 0; y < h; y++) {
								const p = y * w + x;
								if (rawEdgeFg[p] && x >= 4 && x + 4 < w && !rawEdgeFg[p - 4] && !rawEdgeFg[p + 4]) rawEdgeFg[p] = 0;
								if (x > 0 && rawEdgeFg[y * w + x - 1] === 0 && x + 3 < w && !rawEdgeFg[y * w + x + 3]) rawEdgeFg[p] = 0;
							}
						}
					}
				}

				const dil = new Uint8Array(total);
				for (let y = 2; y < h - 2; y++) {
					for (let x = 2; x < w - 2; x++) {
						const p = y * w + x;
						if (!rawEdgeFg[p]) continue;
						for (let dy = -2; dy <= 2; dy++) {
							for (let dx = -2; dx <= 2; dx++) {
								if (dx * dx + dy * dy <= 5) dil[(y + dy) * w + (x + dx)] = 1;
							}
						}
					}
				}
				const closedFg = new Uint8Array(total);
				for (let y = 2; y < h - 2; y++) {
					for (let x = 2; x < w - 2; x++) {
						const p = y * w + x;
						if (!dil[p]) continue;
						let keep = true;
						for (let dy = -1; dy <= 1 && keep; dy++) {
							for (let dx = -1; dx <= 1; dx++) {
								if (!dil[(y + dy) * w + (x + dx)]) { keep = false; break; }
							}
						}
						if (keep || rawEdgeFg[p]) closedFg[p] = 1;
					}
				}

				const extBg = new Uint8Array(total);
				let sp = 0;
				for (let x = 0; x < w; x++) {
					if (!closedFg[x]) { extBg[x] = 1; bfs[sp++] = x; }
					const b = (h - 1) * w + x;
					if (!closedFg[b] && !extBg[b]) { extBg[b] = 1; bfs[sp++] = b; }
				}
				for (let y = 1; y < h - 1; y++) {
					const l = y * w, r = y * w + w - 1;
					if (!closedFg[l] && !extBg[l]) { extBg[l] = 1; bfs[sp++] = l; }
					if (!closedFg[r] && !extBg[r]) { extBg[r] = 1; bfs[sp++] = r; }
				}
				while (sp > 0) {
					const p = bfs[--sp], x = p % w, y = (p - x) / w;
					if (x > 0 && !extBg[p - 1] && !closedFg[p - 1]) { extBg[p - 1] = 1; bfs[sp++] = p - 1; }
					if (x + 1 < w && !extBg[p + 1] && !closedFg[p + 1]) { extBg[p + 1] = 1; bfs[sp++] = p + 1; }
					if (y > 0 && !extBg[p - w] && !closedFg[p - w]) { extBg[p - w] = 1; bfs[sp++] = p - w; }
					if (y + 1 < h && !extBg[p + w] && !closedFg[p + w]) { extBg[p + w] = 1; bfs[sp++] = p + w; }
				}
				for (let p = 0; p < total; p++) if (!extBg[p]) fgMask[p] = 1;
			}
		}

		report(0.55);

		const minIsland = Math.max(12, Math.round(total * lerp(0.0025, 0.00035, detailLevel)));
		const seenFg = new Uint8Array(total);
		for (let s = 0; s < total; s++) {
			if (!fgMask[s] || seenFg[s]) continue;
			let sp = 0;
			const comp = [];
			seenFg[s] = 1; bfs[sp++] = s;
			while (sp > 0) {
				const p = bfs[--sp], x = p % w, y = (p - x) / w;
				comp.push(p);
				if (x > 0 && fgMask[p - 1] && !seenFg[p - 1]) { seenFg[p - 1] = 1; bfs[sp++] = p - 1; }
				if (x + 1 < w && fgMask[p + 1] && !seenFg[p + 1]) { seenFg[p + 1] = 1; bfs[sp++] = p + 1; }
				if (y > 0 && fgMask[p - w] && !seenFg[p - w]) { seenFg[p - w] = 1; bfs[sp++] = p - w; }
				if (y + 1 < h && fgMask[p + w] && !seenFg[p + w]) { seenFg[p + w] = 1; bfs[sp++] = p + w; }
			}
			if (comp.length < minIsland) for (const p of comp) fgMask[p] = 0;
		}

		const W = w + 2, H = h + 2;
		const field = new Float32Array(W * H);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				let sum = 0, cnt = 0;
				for (let dy = -1; dy <= 1; dy++) {
					const ny = y + dy;
					if (ny < 0 || ny >= h) continue;
					for (let dx = -1; dx <= 1; dx++) {
						const nx = x + dx;
						if (nx < 0 || nx >= w) continue;
						const wt = (!dx && !dy) ? 4 : (!dx || !dy) ? 2 : 1;
						sum += fgMask[ny * w + nx] * wt;
						cnt += wt;
					}
				}
				field[(y + 1) * W + (x + 1)] = sum / cnt;
			}
		}

		report(0.78);

		const minHoleArea = Math.max(180, total * lerp(0.08, 0.015, detailLevel));
		const tol = lerp(0.95, 0.26, detailLevel);
		const rings = extractContours(field, w, h, 0, 0, 0.5).filter(r => {
			const sa = ringSignedArea(r);
			return sa > 0 ? sa >= minIsland * 0.6 : Math.abs(sa) >= minHoleArea;
		});

		if (rings.length) {
			const subpaths = [];
			let minX = w, minY = h, maxX = 0, maxY = 0;
			for (const ring of rings) {
				for (const [rx, ry] of ring) {
					if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
					if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
				}
				const fitted = fitRingCurves(ring, tol);
				if (fitted.curves.length) subpaths.push(fitted.curves);
			}
			if (rings.length === 1) {
				const fitted = fitRingCurves(rings[0], tol);
				const prim = recognizePrimitive(fitted.ring, fitted.corners);
				if (fitted.curves.length) emitShapeRecord(prim, [fitted.curves], fillHex, null, [minX, minY, maxX, maxY]);
			} else if (subpaths.length) {
				emitShapeRecord(null, subpaths, fillHex, null, [minX, minY, maxX, maxY]);
			}
		}

		report(1);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'silhouette'}};
	}

	if (isInkScene) {
		const hiCut = sampleL[Math.floor(sampleLen * 0.72)] || 0.85;
		const loCut = sampleL[Math.max(0, Math.floor(sampleLen * 0.025))] || 0.2;
		let paperL;
		if (forcedInkMode === 'sketch') {
			const gx = 8, gy = 8, pts = [];
			let maxCell = 0;
			const fallbackL = sampleL[Math.floor(sampleLen * 0.80)] || 0.88;
			for (let cy = 0; cy < gy; cy++) {
				const y0 = Math.floor(cy * h / gy), y1 = Math.max(y0 + 1, Math.floor((cy + 1) * h / gy));
				for (let cx = 0; cx < gx; cx++) {
					const x0 = Math.floor(cx * w / gx), x1 = Math.max(x0 + 1, Math.floor((cx + 1) * w / gx));
					const vals = [];
					for (let y = y0; y < y1; y += 2) {
						const row = y * w;
						for (let x = x0; x < x1; x += 2) if (opaque[row + x]) vals.push(labL[row + x]);
					}
					vals.sort((a, b) => a - b);
					const v85 = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.85))] : fallbackL;
					if (v85 > maxCell) maxCell = v85;
					pts.push({nx: ((cx + 0.5) / gx) * 2 - 1, ny: ((cy + 0.5) / gy) * 2 - 1, v: v85});
				}
			}
			const paperPts = pts.filter(pt => pt.v >= maxCell - 0.12);
			const K = 5, mat = Array.from({length: K}, () => new Float64Array(K + 1));
			for (const pt of (paperPts.length >= 8 ? paperPts : pts)) {
				const b = [1, pt.nx, pt.ny, pt.nx * pt.nx, pt.ny * pt.ny];
				for (let i = 0; i < K; i++) {
					for (let j = 0; j < K; j++) mat[i][j] += b[i] * b[j];
					mat[i][K] += b[i] * pt.v;
				}
			}
			for (let i = 0; i < K; i++) {
				let piv = i;
				for (let r = i + 1; r < K; r++) if (Math.abs(mat[r][i]) > Math.abs(mat[piv][i])) piv = r;
				const tmp = mat[i]; mat[i] = mat[piv]; mat[piv] = tmp;
				if (Math.abs(mat[i][i]) < 1e-12) continue;
				for (let r = 0; r < K; r++) {
					if (r === i) continue;
					const f = mat[r][i] / mat[i][i];
					for (let c = i; c <= K; c++) mat[r][c] -= f * mat[i][c];
				}
			}
			const c0 = Math.abs(mat[0][0]) > 1e-12 ? mat[0][K] / mat[0][0] : fallbackL;
			const c1 = Math.abs(mat[1][1]) > 1e-12 ? mat[1][K] / mat[1][1] : 0;
			const c2 = Math.abs(mat[2][2]) > 1e-12 ? mat[2][K] / mat[2][2] : 0;
			const c3 = Math.abs(mat[3][3]) > 1e-12 ? mat[3][K] / mat[3][3] : 0;
			const c4 = Math.abs(mat[4][4]) > 1e-12 ? mat[4][K] / mat[4][4] : 0;
			paperL = new Float32Array(total);
			const invW = 2 / Math.max(1, w), invH = 2 / Math.max(1, h);
			for (let y = 0; y < h; y++) {
				const ny = (y + 0.5) * invH - 1, ny2 = ny * ny, row = y * w;
				const rowBase = c0 + c2 * ny + c4 * ny2;
				for (let x = 0; x < w; x++) {
					const nx = (x + 0.5) * invW - 1;
					paperL[row + x] = Math.max(0.15, Math.min(1, rowBase + c1 * nx + c3 * nx * nx));
				}
			}
		} else {
			const envRadius = Math.max(18, Math.min(64, Math.floor(Math.min(w, h) / 10)));
			const pass1 = boxBlurFloat(labL, envRadius);
			const lifted = new Float32Array(total);
			for (let p = 0; p < total; p++) lifted[p] = Math.max(labL[p], pass1[p]);
			paperL = boxBlurFloat(lifted, Math.max(8, envRadius >> 1));
		}

		let prSum = 0, pgSum = 0, pbSum = 0, pCnt = 0;
		let irSum = 0, igSum = 0, ibSum = 0, iCnt = 0;
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			if (labL[p] >= hiCut) { prSum += linR[p]; pgSum += linG[p]; pbSum += linB[p]; pCnt++; }
			if (labL[p] <= loCut) { irSum += linR[p]; igSum += linG[p]; ibSum += linB[p]; iCnt++; }
		}
		let pR = pCnt ? prSum / pCnt : 1, pG = pCnt ? pgSum / pCnt : 1, pB = pCnt ? pbSum / pCnt : 1;
		let iR = iCnt ? irSum / iCnt : 0.05, iG = iCnt ? igSum / iCnt : 0.05, iB = iCnt ? ibSum / iCnt : 0.05;
		const desaturateSketch = forcedInkMode === 'ink' || (forcedInkMode === 'sketch' && p98Chroma >= 0.045);
		if (desaturateSketch) {
			const pLum = 0.2126 * pR + 0.7152 * pG + 0.0722 * pB;
			const iLum = 0.2126 * iR + 0.7152 * iG + 0.0722 * iB;
			pR = pG = pB = pLum;
			iR = iG = iB = iLum;
		}
		const paperHex = rgbToHex(linToSrgbByte(pR), linToSrgbByte(pG), linToSrgbByte(pB));

		let paperGrad = null;
		if (subpixelMdl && opaqueCount === total && forcedInkMode !== 'ink') {
			const RINGS = 5;
			const rSum = new Float64Array(RINGS), gSum = new Float64Array(RINGS), bSum = new Float64Array(RINGS), rCnt = new Float64Array(RINGS);
			const maxRad = Math.SQRT2;
			for (let y = 0; y < h; y += 2) {
				for (let x = 0; x < w; x += 2) {
					const p = y * w + x;
					if (paperL[p] - labL[p] > 0.026) continue;
					const nr = Math.min(0.999, Math.hypot((x - w * 0.5) / (w * 0.5), (y - h * 0.5) / (h * 0.5)) / maxRad);
					const bi = Math.min(RINGS - 1, (nr * RINGS) | 0);
					rSum[bi] += linR[p]; gSum[bi] += linG[p]; bSum[bi] += linB[p]; rCnt[bi]++;
				}
			}
			if (rCnt[0] > 30 && rCnt[RINGS - 1] > 30) {
				const diff = Math.hypot(rSum[0] / rCnt[0] - rSum[RINGS - 1] / rCnt[RINGS - 1], gSum[0] / rCnt[0] - gSum[RINGS - 1] / rCnt[RINGS - 1]);
				if (diff > 0.022 && requestedColors !== 2) {
					let lastHex = paperHex;
					const stops = [];
					for (let k = 0; k < RINGS; k++) {
						if (rCnt[k] > 10) lastHex = rgbToHex(linToSrgbByte(rSum[k] / rCnt[k]), linToSrgbByte(gSum[k] / rCnt[k]), linToSrgbByte(bSum[k] / rCnt[k]));
						stops.push(`<stop offset="${Math.round(k * 100 / (RINGS - 1))}%" stop-color="${lastHex}"/>`);
					}
					const rPx = Math.hypot(w * 0.5, h * 0.5);
					paperGrad = gid => `<radialGradient id="${gid}" gradientUnits="userSpaceOnUse" cx="${fmt(w * 0.5)}" cy="${fmt(h * 0.5)}" r="${fmt(rPx)}">${stops.join('')}</radialGradient>`;
				}
			}
		} else if (opaqueCount === total && forcedInkMode !== 'ink') {
			let centerSumR = 0, centerSumG = 0, centerSumB = 0, centerCnt = 0;
			let cornerSumR = 0, cornerSumG = 0, cornerSumB = 0, cornerCnt = 0;
			for (let y = 0; y < h; y += 2) {
				for (let x = 0; x < w; x += 2) {
					const p = y * w + x;
					if (paperL[p] - labL[p] > 0.03) continue;
					const nr = Math.hypot((x - w * 0.5) / (w * 0.5), (y - h * 0.5) / (h * 0.5));
					if (nr < 0.45) { centerSumR += linR[p]; centerSumG += linG[p]; centerSumB += linB[p]; centerCnt++; }
					else if (nr > 0.95) { cornerSumR += linR[p]; cornerSumG += linG[p]; cornerSumB += linB[p]; cornerCnt++; }
				}
			}
			if (centerCnt > 40 && cornerCnt > 40) {
				let cr = centerSumR / centerCnt, cg = centerSumG / centerCnt, cb = centerSumB / centerCnt;
				let er = cornerSumR / cornerCnt, eg = cornerSumG / cornerCnt, eb = cornerSumB / cornerCnt;
				if (desaturateSketch) {
					cr = cg = cb = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
					er = eg = eb = 0.2126 * er + 0.7152 * eg + 0.0722 * eb;
				}
				const cHex = rgbToHex(linToSrgbByte(cr), linToSrgbByte(cg), linToSrgbByte(cb));
				const eHex = rgbToHex(linToSrgbByte(er), linToSrgbByte(eg), linToSrgbByte(eb));
				const diff = Math.hypot(cr - er, cg - eg);
				if (cHex !== eHex && diff > 0.025 && requestedColors !== 2) {
					paperGrad = gid => `<radialGradient id="${gid}" cx="50%" cy="50%" r="72%"><stop offset="0%" stop-color="${cHex}"/><stop offset="100%" stop-color="${eHex}"/></radialGradient>`;
				}
			}
		}
		if (opaqueCount === total) {
			emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], paperHex, paperGrad, [0, 0, w, h]);
		}

		let darkness = new Float32Array(total);
		let midTonePixels = 0, inkPixels = 0;
		const floorOffset = forcedInkMode === 'sketch' ? 0.014 : 0.028;
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			const span = Math.max(0.14, paperL[p] - loCut);
			const d = Math.max(0, Math.min(1, (paperL[p] - labL[p] - floorOffset) / span));
			darkness[p] = d;
			if (d >= 0.18) inkPixels++;
			if (d >= 0.20 && d <= 0.58) midTonePixels++;
		}



		let tonalSketch, levels;
		if (forcedInkMode === 'sketch') {
			tonalSketch = true;
			levels = modeSize === 'small' ? [0.07, 0.18, 0.34, 0.54] : [0.045, 0.11, 0.19, 0.29, 0.42, 0.58];
		} else if (forcedInkMode === 'ink') {
			tonalSketch = false;
			const dHist = new Int32Array(128);
			let nzCnt = 0, nzSum = 0;
			for (let p = 0; p < total; p++) {
				const d = darkness[p];
				if (d <= 0.04) continue;
				const b = Math.min(127, (d * 127.99) | 0);
				dHist[b]++; nzCnt++; nzSum += b;
			}
			let otsu = 0.40;
			if (nzCnt > 32) {
				let wB = 0, sumB = 0, bestVar = -1, bestBin = 50;
				for (let b = 8; b < 110; b++) {
					wB += dHist[b];
					if (!wB) continue;
					const wF = nzCnt - wB;
					if (!wF) break;
					sumB += b * dHist[b];
					const mB = sumB / wB, mF = (nzSum - sumB) / wF;
					const between = wB * wF * (mB - mF) * (mB - mF);
					if (between > bestVar) { bestVar = between; bestBin = b; }
				}
				otsu = Math.max(0.24, Math.min(0.50, (bestBin + 0.5) / 128));
			}
			levels = [otsu];
		} else {
			tonalSketch = requestedColors === 'auto' && inkPixels > 0 && (midTonePixels / inkPixels) > 0.34;
			levels = tonalSketch ? [0.22, 0.44, 0.68] : [0.43];
		}

		report(0.45);
		const field = new Float32Array((w + 2) * (h + 2));
		const minRingArea = (!forcedInkMode && modeSize !== 'small' && detailName === 'high') ? 1.0 : Math.max(1.0, detailCfg.speck * 0.5);
		for (let li = 0; li < levels.length; li++) {
			const lv = levels[li], nextLv = levels[li + 1] ?? 1.01;
			field.fill(0);
			let bandR = 0, bandG = 0, bandB = 0, bandCnt = 0;
			for (let y = 0; y < h; y++) {
				const row = y * w, fRow = (y + 1) * (w + 2) + 1;
				for (let x = 0; x < w; x++) {
					const p = row + x, d = darkness[p];
					field[fRow + x] = d;
					if (d >= lv && (li === levels.length - 1 || d < nextLv)) {
						bandR += linR[p]; bandG += linG[p]; bandB += linB[p]; bandCnt++;
					}
				}
			}
			let layerHex;
			if (bandCnt > 0) {
				let lr = bandR / bandCnt, lg = bandG / bandCnt, lb = bandB / bandCnt;
				if (desaturateSketch) {
					const lum = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
					lr = lg = lb = lum;
				}
				layerHex = rgbToHex(linToSrgbByte(lr), linToSrgbByte(lg), linToSrgbByte(lb));
			} else {
				layerHex = rgbToHex(linToSrgbByte(iR), linToSrgbByte(iG), linToSrgbByte(iB));
			}
			const layerMinArea = forcedInkMode === 'sketch'
				? Math.max(1.5, detailCfg.speck * 0.5)
				: minRingArea;
			const rings = extractContours(field, w, h, 0, 0, lv)
				.filter(r => Math.abs(ringSignedArea(r)) >= layerMinArea);
			if (!rings.length) continue;
			if (!splitComponents) {
				let minX = w, minY = h, maxX = 0, maxY = 0;
				const subpaths = [];
				for (const ring of rings) {
					for (const [rx, ry] of ring) {
						if (rx < minX) minX = rx;
						if (rx > maxX) maxX = rx;
						if (ry < minY) minY = ry;
						if (ry > maxY) maxY = ry;
					}
					const fitted = fitRingCurves(ring, detailCfg.tolerance);
					if (fitted.curves.length) subpaths.push(fitted.curves);
				}
				if (subpaths.length) emitShapeRecord(null, subpaths, layerHex, null, [minX, minY, maxX, maxY]);
				continue;
			}
			const ringBounds = ring => {
				let x0 = w, y0 = h, x1 = 0, y1 = 0;
				for (const [rx, ry] of ring) {
					if (rx < x0) x0 = rx;
					if (rx > x1) x1 = rx;
					if (ry < y0) y0 = ry;
					if (ry > y1) y1 = ry;
				}
				return [x0, y0, x1, y1];
			};
			const pointInRing = (pt, ring) => {
				let inside = false;
				for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
					const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
					if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) inside = !inside;
				}
				return inside;
			};
			const outers = [], holes = [];
			for (const ring of rings) {
				const area = ringSignedArea(ring);
				if (area >= 0) outers.push({ring, area, bbox: ringBounds(ring), holes: []});
				else holes.push({ring, area: -area, bbox: ringBounds(ring)});
			}
			outers.sort((a, b) => a.area - b.area);
			for (const hole of holes) {
				const probe = hole.ring[0];
				for (const outer of outers) {
					if (outer.area <= hole.area) continue;
					if (probe[0] < outer.bbox[0] || probe[0] > outer.bbox[2] || probe[1] < outer.bbox[1] || probe[1] > outer.bbox[3]) continue;
					if (pointInRing(probe, outer.ring)) { outer.holes.push(hole); break; }
				}
			}
			outers.sort((a, b) => b.area - a.area);
			const mergeSpecks = drawShapes.length + outers.length > 1500;
			const speckSubpaths = [], speckBox = [w, h, 0, 0];
			for (const comp of outers) {
				const bbox = comp.bbox.slice();
				const fittedOuter = fitRingCurves(comp.ring, detailCfg.tolerance);
				if (!fittedOuter.curves.length) continue;
				if (!comp.holes.length) {
					const prim = recognizePrimitive(fittedOuter.ring, fittedOuter.corners);
					if (prim) { emitShapeRecord(prim, [fittedOuter.curves], layerHex, null, bbox); continue; }
				}
				const subpaths = [fittedOuter.curves];
				for (const hole of comp.holes) {
					if (hole.bbox[0] < bbox[0]) bbox[0] = hole.bbox[0];
					if (hole.bbox[1] < bbox[1]) bbox[1] = hole.bbox[1];
					if (hole.bbox[2] > bbox[2]) bbox[2] = hole.bbox[2];
					if (hole.bbox[3] > bbox[3]) bbox[3] = hole.bbox[3];
					const fittedHole = fitRingCurves(hole.ring, detailCfg.tolerance);
					if (fittedHole.curves.length) subpaths.push(fittedHole.curves);
				}
				if (mergeSpecks && (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) < 144) {
					if (bbox[0] < speckBox[0]) speckBox[0] = bbox[0];
					if (bbox[1] < speckBox[1]) speckBox[1] = bbox[1];
					if (bbox[2] > speckBox[2]) speckBox[2] = bbox[2];
					if (bbox[3] > speckBox[3]) speckBox[3] = bbox[3];
					for (const sp of subpaths) speckSubpaths.push(sp);
				} else {
					emitShapeRecord(null, subpaths, layerHex, null, bbox);
				}
			}
			if (speckSubpaths.length) emitShapeRecord(null, speckSubpaths, layerHex, null, speckBox);
		}
		report(1);
		const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${origW}" height="${origH}" data-rapier-traced="1">${defsMarkup}${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: origW, height: origH, stats: {colors: levels.length + (opaqueCount === total ? 1 : 0), shapes: svgElements.length, mode: tonalSketch ? 'sketch' : 'ink', ...(modeKind && {kind: modeKind, size: modeSize})}};
	}

	const isPoster = mode === 'poster';
	const activeCfg = isPoster
		? {
			maxAutoColors: Math.round(lerp(5, 14, detailLevel)),
			mergeDe: lerp(0.065, 0.032, detailLevel),
			speck: Math.round(lerp(48, 12, detailLevel)),
			tolerance: lerp(1.0, 0.34, detailLevel),
			bilateralPasses: 3,
			sigmaR: lerp(0.085, 0.048, detailLevel),
			minGradArea: Infinity,
		}
		: detailCfg;
	let fL = labL, fA = labA, fB = labB;
	if ((isPoster || flatGraphicRatio < 0.65) && activeCfg.bilateralPasses > 0) {
		fL = new Float32Array(labL); fA = new Float32Array(labA); fB = new Float32Array(labB);
		const maxD2 = activeCfg.sigmaR * activeCfg.sigmaR * 6;
		const inv2SigmaR2 = 1 / (2 * activeCfg.sigmaR * activeCfg.sigmaR);
		const expLut = detailCfg.crackFree ? new Float32Array(257) : null;
		if (expLut) for (let i = 0; i <= 256; i++) expLut[i] = Math.exp(-(i / 256) * 3);
		const lutScale = 256 / maxD2;
		for (let pass = 0; pass < activeCfg.bilateralPasses; pass++) {
			const nL = new Float32Array(fL), nA = new Float32Array(fA), nB = new Float32Array(fB);
			for (let y = 1; y < h - 1; y++) {
				const row = y * w;
				for (let x = 1; x < w - 1; x++) {
					const p = row + x;
					if (!opaque[p]) continue;
					const cL = fL[p], cA = fA[p], cB = fB[p];
					let sL = cL, sA = cA, sB = cB, wSum = 1;
					for (let dy = -1; dy <= 1; dy++) {
						const qRow = row + dy * w;
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const q = qRow + x + dx;
							if (!opaque[q]) continue;
							const dL = fL[q] - cL, dA = fA[q] - cA, dB = fB[q] - cB;
							const d2 = dL * dL + dA * dA + dB * dB;
							if (d2 > maxD2) continue;
							const sw = dx && dy ? 0.6 : 0.85;
							const wt = sw * (expLut ? expLut[(d2 * lutScale) | 0] : Math.exp(-d2 * inv2SigmaR2));
							sL += fL[q] * wt; sA += fA[q] * wt; sB += fB[q] * wt; wSum += wt;
						}
					}
					nL[p] = sL / wSum; nA[p] = sA / wSum; nB[p] = sB / wSum;
				}
			}
			fL = nL; fA = nA; fB = nB;
		}
	}

	const isAA = new Uint8Array(total);
	for (let y = 1; y < h - 1; y++) {
		const row = y * w;
		for (let x = 1; x < w - 1; x++) {
			const p = row + x;
			if (!opaque[p]) continue;
			let minP = p, maxP = p, minVal = fL[p], maxVal = fL[p];
			for (let dy = -1; dy <= 1; dy++) {
				const qRow = row + dy * w;
				for (let dx = -1; dx <= 1; dx++) {
					const q = qRow + x + dx;
					if (!opaque[q]) continue;
					if (fL[q] < minVal) { minVal = fL[q]; minP = q; }
					if (fL[q] > maxVal) { maxVal = fL[q]; maxP = q; }
				}
			}
			const dL = fL[maxP] - fL[minP], dA = fA[maxP] - fA[minP], dB = fB[maxP] - fB[minP];
			if (dL * dL + dA * dA + dB * dB < 0.0064) continue;
			const vx = linR[maxP] - linR[minP], vy = linG[maxP] - linG[minP], vz = linB[maxP] - linB[minP];
			const v2 = vx * vx + vy * vy + vz * vz;
			if (v2 < 1e-4) continue;
			const ux = linR[p] - linR[minP], uy = linG[p] - linG[minP], uz = linB[p] - linB[minP];
			const t = (ux * vx + uy * vy + uz * vz) / v2;
			if (t > 0.14 && t < 0.86) {
				const rx = ux - t * vx, ry = uy - t * vy, rz = uz - t * vz;
				if (rx * rx + ry * ry + rz * rz < 0.0018 * v2 + 0.00012) isAA[p] = 1;
			}
		}
	}

	report(0.22);

	const binSlot = new Int32Array(32768).fill(-1);
	const binCount = new Int32Array(32768);
	const binSumL = new Float64Array(32768), binSumA = new Float64Array(32768), binSumB = new Float64Array(32768);
	const binSumR = new Float64Array(32768), binSumG = new Float64Array(32768), binSumBl = new Float64Array(32768);
	let numBins = 0;
	const addPixelToBins = p => {
		const bL = Math.max(0, Math.min(31, (fL[p] * 31.99) | 0));
		const bA = Math.max(0, Math.min(31, ((fA[p] + 0.4) * 39.99) | 0));
		const bB = Math.max(0, Math.min(31, ((fB[p] + 0.4) * 39.99) | 0));
		const key = (bL << 10) | (bA << 5) | bB;
		let s = binSlot[key];
		if (s < 0) { s = numBins++; binSlot[key] = s; }
		binCount[s]++;
		binSumL[s] += fL[p]; binSumA[s] += fA[p]; binSumB[s] += fB[p];
		binSumR[s] += linR[p]; binSumG[s] += linG[p]; binSumBl[s] += linB[p];
	};
	let interiorAdded = 0;
	for (let p = 0; p < total; p++) {
		if (opaque[p] && !isAA[p]) { addPixelToBins(p); interiorAdded++; }
	}
	if (interiorAdded < Math.min(64, opaqueCount >> 2)) {
		for (let p = 0; p < total; p++) if (opaque[p] && isAA[p]) addPixelToBins(p);
	}
	const bins = new Array(numBins);
	for (let s = 0; s < numBins; s++) {
		const cnt = binCount[s], inv = 1 / cnt;
		const chroma = Math.hypot(binSumA[s] * inv, binSumB[s] * inv);
		const weight = (cnt ** 0.66) * (1 + 1.8 * chroma);
		bins[s] = {
			count: cnt, weight,
			L: binSumL[s] * inv, A: binSumA[s] * inv, B: binSumB[s] * inv,
			r: binSumR[s] * inv, g: binSumG[s] * inv, b: binSumBl[s] * inv,
		};
	}
	bins.sort((a, b) => b.count - a.count);

	const targetK = requestedColors === 'auto' ? activeCfg.maxAutoColors : requestedColors;
	const centroids = [];
	if (bins.length) {
		centroids.push({L: bins[0].L, A: bins[0].A, B: bins[0].B, r: bins[0].r, g: bins[0].g, b: bins[0].b});
		const minDist2 = new Float64Array(bins.length).fill(Infinity);
		while (centroids.length < targetK && centroids.length < bins.length) {
			const last = centroids[centroids.length - 1];
			let bestIdx = -1, bestScore = -1, worstRaw = 0;
			for (let i = 0; i < bins.length; i++) {
				const dL = bins[i].L - last.L, dA = bins[i].A - last.A, dB = bins[i].B - last.B;
				const d2 = dL * dL + dA * dA + dB * dB;
				if (d2 < minDist2[i]) minDist2[i] = d2;
				if (bins[i].count >= 3 && minDist2[i] > worstRaw) worstRaw = minDist2[i];
				const score = minDist2[i] * bins[i].weight;
				if (score > bestScore) { bestScore = score; bestIdx = i; }
			}
			if (requestedColors === 'auto' && centroids.length >= 2 && Math.sqrt(worstRaw) < activeCfg.mergeDe * 0.95) break;
			if (subpixelMdl && requestedColors === 'auto' && centroids.length >= 8) {
				let mdlResidual = 0;
				for (let i = 0; i < bins.length; i++) mdlResidual += minDist2[i] * bins[i].count;
				if (mdlResidual < (detailName === 'high' ? 0.000048 : 0.00022) * opaqueCount) break;
			}
			if (bestIdx < 0 || minDist2[bestIdx] < 1e-7) break;
			const b = bins[bestIdx];
			centroids.push({L: b.L, A: b.A, B: b.B, r: b.r, g: b.g, b: b.b});
		}
	}

	for (let iter = 0; iter < 14 && centroids.length > 1; iter++) {
		const k = centroids.length;
		const sL = new Float64Array(k), sA = new Float64Array(k), sB = new Float64Array(k);
		const sR = new Float64Array(k), sG = new Float64Array(k), sBl = new Float64Array(k), sW = new Float64Array(k);
		for (let i = 0; i < bins.length; i++) {
			const b = bins[i];
			let best = 0, bestD = Infinity;
			for (let c = 0; c < k; c++) {
				const dL = b.L - centroids[c].L, dA = b.A - centroids[c].A, dB = b.B - centroids[c].B;
				const d = dL * dL + dA * dA + dB * dB;
				if (d < bestD) { bestD = d; best = c; }
			}
			const wt = b.weight;
			sL[best] += b.L * wt; sA[best] += b.A * wt; sB[best] += b.B * wt;
			sR[best] += b.r * wt; sG[best] += b.g * wt; sBl[best] += b.b * wt; sW[best] += wt;
		}
		for (let c = 0; c < k; c++) {
			if (sW[c] > 0) {
				const inv = 1 / sW[c];
				centroids[c] = {L: sL[c] * inv, A: sA[c] * inv, B: sB[c] * inv, r: sR[c] * inv, g: sG[c] * inv, b: sBl[c] * inv};
			}
		}
	}

	const mergeThresh = requestedColors === 'auto' ? activeCfg.mergeDe : 0.008;
	for (let i = 0; i < centroids.length; i++) {
		for (let j = centroids.length - 1; j > i; j--) {
			const d = Math.hypot(centroids[i].L - centroids[j].L, centroids[i].A - centroids[j].A, centroids[i].B - centroids[j].B);
			if (d < mergeThresh && centroids.length > 2) centroids.splice(j, 1);
		}
	}
	const K = centroids.length;
	const centL = new Float64Array(K), centA = new Float64Array(K), centB = new Float64Array(K);
	const centR = new Float64Array(K), centG = new Float64Array(K), centBl = new Float64Array(K);
	for (let c = 0; c < K; c++) {
		centL[c] = centroids[c].L; centA[c] = centroids[c].A; centB[c] = centroids[c].B;
		centR[c] = centroids[c].r; centG[c] = centroids[c].g; centBl[c] = centroids[c].b;
	}
	const labels = new Int16Array(total).fill(-1);
	for (let p = 0; p < total; p++) {
		if (!opaque[p]) continue;
		let best = 0, bestD = Infinity;
		const pL = fL[p], pA = fA[p], pB = fB[p];
		for (let c = 0; c < K; c++) {
			const dL = pL - centL[c], dA = pA - centA[c], dB = pB - centB[c];
			const d = dL * dL + dA * dA + dB * dB;
			if (d < bestD) { bestD = d; best = c; }
		}
		labels[p] = best;
	}

	if (K > 2) {
		const nextLabels = new Int16Array(labels);
		for (let y = 1; y < h - 1; y++) {
			const row = y * w;
			for (let x = 1; x < w - 1; x++) {
				const p = row + x;
				if (!isAA[p]) continue;
				let candA = -1, candB = -1, bestDA = Infinity, bestDB = Infinity;
				for (let dy = -1; dy <= 1; dy++) {
					const qRow = row + dy * w;
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const q = qRow + x + dx;
						if (!opaque[q] || isAA[q]) continue;
						const lb = labels[q];
						const dR = linR[p] - centR[lb], dG = linG[p] - centG[lb], dBl = linB[p] - centBl[lb];
						const d = dR * dR + dG * dG + dBl * dBl;
						if (lb === candA) { if (d < bestDA) bestDA = d; }
						else if (lb === candB) { if (d < bestDB) bestDB = d; }
						else if (d < bestDA) { candB = candA; bestDB = bestDA; candA = lb; bestDA = d; }
						else if (d < bestDB) { candB = lb; bestDB = d; }
					}
				}
				if (candA >= 0 && candB >= 0 && candA !== candB && labels[p] !== candA && labels[p] !== candB) {
					nextLabels[p] = bestDA <= bestDB ? candA : candB;
				}
			}
		}
		labels.set(nextLabels);
	}

	if (isPoster || (subpixelMdl && K > 4 && flatGraphicRatio < 0.75)) {
		const pottsPasses = isPoster ? 2 : 1;
		const pottsLambda = isPoster ? lerp(0.0045, 0.0018, detailLevel) : (detailName === 'high' ? 0.00018 : 0.0010);
		for (let pPass = 0; pPass < pottsPasses; pPass++) {
		const pottsNext = new Int16Array(labels);
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (!opaque[p] || isAA[p]) continue;
				const cur = labels[p];
				const l0 = labels[p - 1], l1 = labels[p + 1], l2 = labels[p - w], l3 = labels[p + w];
				if (l0 === cur && l1 === cur && l2 === cur && l3 === cur) continue;
				if ((l0 !== cur && l1 !== cur) || (l2 !== cur && l3 !== cur)) {
					const maxNbrContrast = Math.max(
						l0 >= 0 ? Math.hypot(centL[cur] - centL[l0], centA[cur] - centA[l0], centB[cur] - centB[l0]) : 0,
						l2 >= 0 ? Math.hypot(centL[cur] - centL[l2], centA[cur] - centA[l2], centB[cur] - centB[l2]) : 0,
					);
					if (maxNbrContrast > 0.08) continue;
				}
				const cands = [cur, l0, l1, l2, l3];
				let bestLb = cur, bestE = Infinity;
				for (let ci = 0; ci < 5; ci++) {
					const c = cands[ci];
					if (c < 0) continue;
					const dL = fL[p] - centL[c], dA = fA[p] - centA[c], dB = fB[p] - centB[c];
					let e = dL * dL + dA * dA + dB * dB;
					if (l0 !== c) e += pottsLambda;
					if (l1 !== c) e += pottsLambda;
					if (l2 !== c) e += pottsLambda;
					if (l3 !== c) e += pottsLambda;
					if (e < bestE) { bestE = e; bestLb = c; }
				}
				pottsNext[p] = bestLb;
			}
		}
		labels.set(pottsNext);
		}
	}
	fL = null; fA = null; fB = null;

	report(0.40);

	let compId = new Int32Array(total).fill(-1);
	const comps = [];
	const stack = new Int32Array(total);
	for (let start = 0; start < total; start++) {
		if (labels[start] < 0 || compId[start] >= 0) continue;
		const id = comps.length, lb = labels[start];
		let sp = 0, count = 0;
		compId[start] = id; stack[sp++] = start;
		while (sp > 0) {
			const p = stack[--sp], x = p % w, y = (p - x) / w;
			count++;
			if (x > 0 && compId[p - 1] < 0 && labels[p - 1] === lb) { compId[p - 1] = id; stack[sp++] = p - 1; }
			if (x + 1 < w && compId[p + 1] < 0 && labels[p + 1] === lb) { compId[p + 1] = id; stack[sp++] = p + 1; }
			if (y > 0 && compId[p - w] < 0 && labels[p - w] === lb) { compId[p - w] = id; stack[sp++] = p - w; }
			if (y + 1 < h && compId[p + w] < 0 && labels[p + w] === lb) { compId[p + w] = id; stack[sp++] = p + w; }
		}
		comps.push({id, label: lb, count});
	}

	if (activeCfg.speck > 1) {
		const smallIds = comps.filter(c => c.count < activeCfg.speck).sort((a, b) => a.count - b.count);
		if (smallIds.length) {
			const slotOfComp = new Int32Array(comps.length).fill(-1);
			const smallOff = new Int32Array(smallIds.length + 1);
			for (let i = 0; i < smallIds.length; i++) {
				slotOfComp[smallIds[i].id] = i;
				smallOff[i + 1] = smallOff[i] + smallIds[i].count;
			}
			const smallCur = new Int32Array(smallOff);
			const smallPixels = new Int32Array(smallOff[smallIds.length]);
			for (let p = 0; p < total; p++) {
				const cid = compId[p];
				if (cid >= 0) {
					const s = slotOfComp[cid];
					if (s >= 0) smallPixels[smallCur[s]++] = p;
				}
			}
			const nbrCountArr = new Int32Array(K);
			const nbrOrder = new Int32Array(K);
			const hcSpeck = modeSize === 'small'
				? (detailCfg.highContrastSpeck ?? activeCfg.speck)
				: (detailName === 'high' ? 2 : Infinity);
			for (let i = 0; i < smallIds.length; i++) {
				const c = smallIds[i], p0 = smallOff[i], p1 = smallOff[i + 1];
				let nbrLen = 0;
				for (let j = p0; j < p1; j++) {
					const p = smallPixels[j], x = p % w, y = (p - x) / w;
					if (x > 0) { const q = p - 1; if (compId[q] !== c.id && labels[q] >= 0) { const lb = labels[q]; if (!nbrCountArr[lb]) nbrOrder[nbrLen++] = lb; nbrCountArr[lb]++; } }
					if (x + 1 < w) { const q = p + 1; if (compId[q] !== c.id && labels[q] >= 0) { const lb = labels[q]; if (!nbrCountArr[lb]) nbrOrder[nbrLen++] = lb; nbrCountArr[lb]++; } }
					if (y > 0) { const q = p - w; if (compId[q] !== c.id && labels[q] >= 0) { const lb = labels[q]; if (!nbrCountArr[lb]) nbrOrder[nbrLen++] = lb; nbrCountArr[lb]++; } }
					if (y + 1 < h) { const q = p + w; if (compId[q] !== c.id && labels[q] >= 0) { const lb = labels[q]; if (!nbrCountArr[lb]) nbrOrder[nbrLen++] = lb; nbrCountArr[lb]++; } }
				}
				if (!nbrLen) continue;
				let bestLb = -1, bestCnt = 0;
				for (let n = 0; n < nbrLen; n++) {
					const lb = nbrOrder[n], cnt = nbrCountArr[lb];
					nbrCountArr[lb] = 0;
					if (cnt > bestCnt) { bestCnt = cnt; bestLb = lb; }
				}
				if (bestLb < 0) continue;
				const contrast = Math.hypot(
					centL[c.label] - centL[bestLb],
					centA[c.label] - centA[bestLb],
					centB[c.label] - centB[bestLb],
				);
				if (c.count >= hcSpeck && contrast > 0.16) continue;
				for (let j = p0; j < p1; j++) labels[smallPixels[j]] = bestLb;
			}
		}
	}

	compId.fill(-1);
	comps.length = 0;
	const compPixelsBuf = new Int32Array(opaqueCount);
	let compPixCursor = 0;
	for (let start = 0; start < total; start++) {
		if (labels[start] < 0 || compId[start] >= 0) continue;
		const id = comps.length, lb = labels[start], pixStart = compPixCursor;
		let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, borderTouches = 0;
		compId[start] = id; stack[sp++] = start;
		while (sp > 0) {
			const p = stack[--sp], x = p % w, y = (p - x) / w;
			compPixelsBuf[compPixCursor++] = p;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
			if (x === 0 || y === 0 || x === w - 1 || y === h - 1) borderTouches++;
			if (x > 0 && compId[p - 1] < 0 && labels[p - 1] === lb) { compId[p - 1] = id; stack[sp++] = p - 1; }
			if (x + 1 < w && compId[p + 1] < 0 && labels[p + 1] === lb) { compId[p + 1] = id; stack[sp++] = p + 1; }
			if (y > 0 && compId[p - w] < 0 && labels[p - w] === lb) { compId[p - w] = id; stack[sp++] = p - w; }
			if (y + 1 < h && compId[p + w] < 0 && labels[p + w] === lb) { compId[p + w] = id; stack[sp++] = p + w; }
		}
		const pixels = compPixelsBuf.subarray(pixStart, compPixCursor);
		comps.push({id, label: lb, pixels, count: pixels.length, x0, y0, x1: x1 + 1, y1: y1 + 1, borderTouches});
	}

	report(0.55);

	const ufParent = Int32Array.from({length: comps.length}, (_, i) => i);
	const ufFind = a => { while (ufParent[a] !== a) { ufParent[a] = ufParent[ufParent[a]]; a = ufParent[a]; } return a; };
	const edgeMap = new Map();
	for (let y = 0; y < h; y++) {
		const row = y * w;
		for (let x = 0; x < w; x++) {
			const p = row + x, ca = compId[p];
			if (ca < 0 || comps[ca].count < 20) continue;
			if (x + 1 < w) {
				const cb = compId[p + 1];
				if (cb >= 0 && ca !== cb && comps[cb].count >= 20) {
					const lo = Math.min(ca, cb), hi = Math.max(ca, cb), key = lo * comps.length + hi;
					let rec = edgeMap.get(key);
					if (!rec) { rec = {a: lo, b: hi, len: 0, stepSum: 0}; edgeMap.set(key, rec); }
					rec.len++;
					rec.stepSum += Math.hypot(labL[p] - labL[p + 1], labA[p] - labA[p + 1], labB[p] - labB[p + 1]);
				}
			}
			if (y + 1 < h) {
				const cb = compId[p + w];
				if (cb >= 0 && ca !== cb && comps[cb].count >= 20) {
					const lo = Math.min(ca, cb), hi = Math.max(ca, cb), key = lo * comps.length + hi;
					let rec = edgeMap.get(key);
					if (!rec) { rec = {a: lo, b: hi, len: 0, stepSum: 0}; edgeMap.set(key, rec); }
					rec.len++;
					rec.stepSum += Math.hypot(labL[p] - labL[p + w], labA[p] - labA[p + w], labB[p] - labB[p + w]);
				}
			}
		}
	}
	const maxCoalesceStep = subpixelMdl && K > 32 ? 0.015 : 0.022;
	const minCoalesceLen = subpixelMdl ? 8 : 6;
	const minCoalesceCount = subpixelMdl ? 24 : 20;
	if (!isPoster) for (const rec of edgeMap.values()) {
		if (rec.len >= minCoalesceLen && (rec.stepSum / rec.len) < maxCoalesceStep && comps[rec.a].count >= minCoalesceCount && comps[rec.b].count >= minCoalesceCount) {
			const ra = ufFind(rec.a), rb = ufFind(rec.b);
			if (ra !== rb) ufParent[rb] = ra;
		}
	}

	function evalMultiStopRamp(samplePts, totVar, coordFn, fixedZeroMin = false) {
		const NUM_STOPS = subpixelMdl ? 9 : 5;
		let tMin = fixedZeroMin ? 0 : Infinity, tMax = -Infinity;
		for (const s of samplePts) {
			const t = coordFn(s.x, s.y);
			s.t = t;
			if (!fixedZeroMin && t < tMin) tMin = t;
			if (t > tMax) tMax = t;
		}
		const span = tMax - tMin;
		if (!(span > 1.5)) return null;
		const sL = new Float64Array(NUM_STOPS), sA = new Float64Array(NUM_STOPS), sB = new Float64Array(NUM_STOPS);
		const sR = new Float64Array(NUM_STOPS), sG = new Float64Array(NUM_STOPS), sBl = new Float64Array(NUM_STOPS), sW = new Float64Array(NUM_STOPS);
		for (const s of samplePts) {
			const u = Math.max(0, Math.min(1, (s.t - tMin) / span)) * (NUM_STOPS - 1);
			const i0 = Math.min(NUM_STOPS - 2, u | 0), f = u - i0;
			const w0 = 1 - f, w1 = f;
			sL[i0] += s.L * w0; sA[i0] += s.A * w0; sB[i0] += s.B * w0;
			sR[i0] += s.r * w0; sG[i0] += s.g * w0; sBl[i0] += s.b * w0; sW[i0] += w0;
			sL[i0 + 1] += s.L * w1; sA[i0 + 1] += s.A * w1; sB[i0 + 1] += s.B * w1;
			sR[i0 + 1] += s.r * w1; sG[i0 + 1] += s.g * w1; sBl[i0 + 1] += s.b * w1; sW[i0 + 1] += w1;
		}
		const pL = new Float64Array(NUM_STOPS), pA = new Float64Array(NUM_STOPS), pB = new Float64Array(NUM_STOPS);
		const hexStops = new Array(NUM_STOPS);
		let prevIdx = -1;
		for (let k = 0; k < NUM_STOPS; k++) {
			if (sW[k] > 1e-3) {
				const inv = 1 / sW[k];
				pL[k] = sL[k] * inv; pA[k] = sA[k] * inv; pB[k] = sB[k] * inv;
				hexStops[k] = rgbToHex(linToSrgbByte(sR[k] * inv), linToSrgbByte(sG[k] * inv), linToSrgbByte(sBl[k] * inv));
				prevIdx = k;
			} else if (prevIdx >= 0) {
				pL[k] = pL[prevIdx]; pA[k] = pA[prevIdx]; pB[k] = pB[prevIdx]; hexStops[k] = hexStops[prevIdx];
			}
		}
		for (let k = NUM_STOPS - 2; k >= 0; k--) {
			if (!hexStops[k] && hexStops[k + 1]) {
				pL[k] = pL[k + 1]; pA[k] = pA[k + 1]; pB[k] = pB[k + 1]; hexStops[k] = hexStops[k + 1];
			}
		}
		let errSum = 0;
		for (const s of samplePts) {
			const u = Math.max(0, Math.min(1, (s.t - tMin) / span)) * (NUM_STOPS - 1);
			const i0 = Math.min(NUM_STOPS - 2, u | 0), f = u - i0;
			const eL = s.L - (pL[i0] * (1 - f) + pL[i0 + 1] * f);
			const eA = s.A - (pA[i0] * (1 - f) + pA[i0 + 1] * f);
			const eB = s.B - (pB[i0] * (1 - f) + pB[i0 + 1] * f);
			errSum += eL * eL + eA * eA + eB * eB;
		}
		const r2 = 1 - errSum / totVar, rmse = Math.sqrt(errSum / samplePts.length);
		return {r2, rmse, tMin, tMax, stops: hexStops.map((hx, k) => `<stop offset="${Math.round(k * 100 / (NUM_STOPS - 1))}%" stop-color="${hx || '#808080'}"/>`).join('')};
	}

	function fitRegionGradient(pixels, x0, y0, x1, y1) {
		const n = pixels.length;
		if (n < activeCfg.minGradArea) return null;
		const step = Math.max(1, Math.floor(n / 3072));
		const samplePts = [];
		let mX = 0, mY = 0, mL = 0, mA = 0, mB = 0, peakP = pixels[0], peakScore = -Infinity;
		for (let i = 0; i < n; i += step) {
			const p = pixels[i];
			if (isAA[p]) continue;
			const x = p % w, y = (p - x) / w;
			samplePts.push({x, y, L: labL[p], A: labA[p], B: labB[p], r: linR[p], g: linG[p], b: linB[p], t: 0});
			mX += x; mY += y; mL += labL[p]; mA += labA[p]; mB += labB[p];
			const sc = labL[p] + 0.5 * Math.hypot(labA[p], labB[p]);
			if (sc > peakScore) { peakScore = sc; peakP = p; }
		}
		const cnt = samplePts.length;
		if (cnt < 32) return null;
		mX /= cnt; mY /= cnt; mL /= cnt; mA /= cnt; mB /= cnt;

		let sxx = 0, sxy = 0, syy = 0, sxL = 0, syL = 0, sxA = 0, syA = 0, sxB = 0, syB = 0, totVar = 0;
		for (const s of samplePts) {
			const dx = s.x - mX, dy = s.y - mY, dL = s.L - mL, dA = s.A - mA, dB = s.B - mB;
			sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
			sxL += dx * dL; syL += dy * dL; sxA += dx * dA; syA += dy * dA; sxB += dx * dB; syB += dy * dB;
			totVar += dL * dL + dA * dA + dB * dB;
		}
		if (Math.sqrt(totVar / cnt) < 0.018) return null;

		const dirs = [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]];
		const det = sxx * syy - sxy * sxy;
		if (Math.abs(det) > 1e-3) {
			const gxL = (sxL * syy - syL * sxy) / det, gyL = (sxx * syL - sxy * sxL) / det;
			const gxA = (sxA * syy - syA * sxy) / det, gyA = (sxx * syA - sxy * sxA) / det;
			const gxB = (sxB * syy - syB * sxy) / det, gyB = (sxx * syB - sxy * sxB) / det;
			const mxx = gxL * gxL + gxA * gxA + gxB * gxB;
			const mxy = gxL * gyL + gxA * gyA + gxB * gyB;
			const myy = gyL * gyL + gyA * gyA + gyB * gyB;
			const ang = 0.5 * Math.atan2(2 * mxy, mxx - myy);
			dirs.push([Math.cos(ang), Math.sin(ang)]);
		}

		const minR2 = subpixelMdl ? (K > 32 ? 0.89 : 0.81) : 0.80;
		const maxRmse = subpixelMdl ? (K > 32 ? 0.019 : 0.026) : 0.028;
		let bestFn = null, bestR2 = minR2;
		for (const [ux, uy] of dirs) {
			const fit = evalMultiStopRamp(samplePts, totVar, (x, y) => x * ux + y * uy, false);
			if (fit && fit.r2 > bestR2 && fit.rmse <= maxRmse) {
				bestR2 = fit.r2;
				const mProj = mX * ux + mY * uy;
				const xStart = mX + (fit.tMin - mProj) * ux, yStart = mY + (fit.tMin - mProj) * uy;
				const xEnd = mX + (fit.tMax - mProj) * ux, yEnd = mY + (fit.tMax - mProj) * uy;
				const stops = fit.stops;
				bestFn = gid => `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${fmt(xStart)}" y1="${fmt(yStart)}" x2="${fmt(xEnd)}" y2="${fmt(yEnd)}">${stops}</linearGradient>`;
			}
		}

		const radCenters = [[(x0 + x1) * 0.5, (y0 + y1) * 0.5], [peakP % w, (peakP / w) | 0]];
		if (subpixelMdl) {
			let hiX = 0, hiY = 0, hiW = 0;
			for (const s of samplePts) {
				const wt = Math.max(0, s.L - mL);
				if (wt > 0) { hiX += s.x * wt; hiY += s.y * wt; hiW += wt; }
			}
			if (hiW > 1e-3) radCenters.push([hiX / hiW, hiY / hiW]);
		}
		for (const [cx, cy] of radCenters) {
			const fit = evalMultiStopRamp(samplePts, totVar, (x, y) => Math.hypot(x - cx, y - cy), subpixelMdl);
			if (fit && fit.r2 > bestR2 + (subpixelMdl ? 0.015 : 0.03) && fit.rmse <= (subpixelMdl ? maxRmse : 0.026)) {
				bestR2 = fit.r2;
				const stops = fit.stops, rMax = Math.max(1, fit.tMax);
				bestFn = gid => `<radialGradient id="${gid}" gradientUnits="userSpaceOnUse" cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(rMax)}">${stops}</radialGradient>`;
			}
		}
		return bestFn;
	}

	const groups = new Map();
	for (const c of comps) {
		const root = ufFind(c.id);
		if (!groups.has(root)) groups.set(root, []);
		groups.get(root).push(c);
	}

	const regions = [];
	const regionOfPixel = new Int32Array(total).fill(-1);
	for (const memberComps of groups.values()) {
		if (memberComps.length > 1) {
			let totalMerged = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, borderTouches = 0;
			for (const c of memberComps) {
				totalMerged += c.count;
				if (c.x0 < x0) x0 = c.x0;
				if (c.y0 < y0) y0 = c.y0;
				if (c.x1 > x1) x1 = c.x1;
				if (c.y1 > y1) y1 = c.y1;
				borderTouches += c.borderTouches;
			}
			const mergedPixels = new Int32Array(totalMerged);
			let mOff = 0;
			for (const c of memberComps) {
				mergedPixels.set(c.pixels, mOff);
				mOff += c.count;
			}
			const gradFn = fitRegionGradient(mergedPixels, x0, y0, x1, y1);
			if (gradFn) {
				const rid = regions.length;
				for (let i = 0; i < totalMerged; i++) regionOfPixel[mergedPixels[i]] = rid;
				regions.push({id: rid, pixels: mergedPixels, count: totalMerged, x0, y0, x1, y1, borderTouches, gradFn});
				continue;
			}
		}
		for (const c of memberComps) {
			const rid = regions.length;
			for (let i = 0; i < c.count; i++) regionOfPixel[c.pixels[i]] = rid;
			const gradFn = c.count >= activeCfg.minGradArea * 2 ? fitRegionGradient(c.pixels, c.x0, c.y0, c.x1, c.y1) : null;
			regions.push({id: rid, pixels: c.pixels, count: c.count, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, borderTouches: c.borderTouches, gradFn});
		}
	}

	for (const reg of regions) {
		let sr = 0, sg = 0, sb = 0, cnt = 0;
		const px = reg.pixels, n = px.length;
		for (let i = 0; i < n; i++) {
			const p = px[i];
			if (!isAA[p]) { sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
		}
		if (!cnt) {
			for (let i = 0; i < n; i++) { const p = px[i]; sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
		}
		reg.r = sr / cnt; reg.g = sg / cnt; reg.b = sb / cnt;
		reg.hex = rgbToHex(linToSrgbByte(reg.r), linToSrgbByte(reg.g), linToSrgbByte(reg.b));
	}

	report(0.70);

	const borderPerimeter = 2 * (w + h);
	let bgRegion = null;
	if (opaqueCount === total) {
		for (const reg of regions) {
			if (reg.borderTouches > borderPerimeter * 0.34 && (!bgRegion || reg.borderTouches > bgRegion.borderTouches)) {
				bgRegion = reg;
			}
		}
	}

	const bgLum = bgRegion ? (0.2126 * bgRegion.r + 0.7152 * bgRegion.g + 0.0722 * bgRegion.b) : 1;
	const ordered = regions.slice().sort((a, b) => {
		if (a === bgRegion) return -1;
		if (b === bgRegion) return 1;
		const boxA = (a.x1 - a.x0) * (a.y1 - a.y0), boxB = (b.x1 - b.x0) * (b.y1 - b.y0);
		if (boxA < 144 && boxB < 144) {
			const lumA = 0.2126 * a.r + 0.7152 * a.g + 0.0722 * a.b;
			const lumB = 0.2126 * b.r + 0.7152 * b.g + 0.0722 * b.b;
			return Math.abs(lumA - bgLum) - Math.abs(lumB - bgLum) || (boxB - boxA);
		}
		return (boxB - boxA) || (b.count - a.count);
	});
	const orderRank = new Int32Array(regions.length);
	for (let i = 0; i < ordered.length; i++) orderRank[ordered[i].id] = i;

	const maxGrid = (w + 8) * (h + 8);
	const stampBuf = new Int32Array(total).fill(-1);
	const sharedField = new Float32Array(maxGrid);
	const sharedRefined = new Float32Array(maxGrid);
	const sharedExt = new Int32Array(total);
	const sharedPocket = new Int32Array(total);
	const sharedQ = new Int32Array(total);
	const sharedCand = new Int32Array(total);
	const sharedPocketList = new Int32Array(total);
	const sharedVisit = new Int32Array(maxGrid);
	const sharedActiveGps = new Int32Array(total);
	const sharedTouched = new Int32Array(maxGrid);
	const sharedActiveCells = new Int32Array(maxGrid);
	const sharedRowMin = new Int32Array(h + 8), sharedRowMax = new Int32Array(h + 8);
	const sharedColMin = new Int32Array(w + 8), sharedColMax = new Int32Array(w + 8);
	let stampCounter = 0, visitCounter = 0;

	function traceSingleRegion(reg, rankFloor) {
		const underSteps = detailCfg.crackFree && activeCfg.tolerance > 0.3 ? Math.ceil(activeCfg.tolerance * 1.6) : 0;
		const pad = 1 + underSteps;
		const bx0 = Math.max(0, reg.x0 - pad), by0 = Math.max(0, reg.y0 - pad);
		const bx1 = Math.min(w, reg.x1 + pad), by1 = Math.min(h, reg.y1 + pad);
		const bw = bx1 - bx0, bh = by1 - by0;
		const W = bw + 2, H = bh + 2, gridLen = W * H;
		const field = sharedField, refined = sharedRefined;
		const myStamp = ++stampCounter;

		let activeLen = reg.pixels.length;
		sharedActiveGps.set(reg.pixels, 0);

		for (let i = 0; i < activeLen; i++) {
			const p = sharedActiveGps[i];
			stampBuf[p] = myStamp;
			const lx = (p % w) - bx0 + 1, ly = ((p / w) | 0) - by0 + 1;
			const fIdx = ly * W + lx;
			field[fIdx] = 1;
			refined[fIdx] = 1;
		}

		if (bw >= 6 && bh >= 6 && reg.pixels.length >= 8) {
			sharedRowMin.fill(bw, 0, bh); sharedRowMax.fill(-1, 0, bh);
			sharedColMin.fill(bh, 0, bw); sharedColMax.fill(-1, 0, bw);
			for (let i = 0; i < activeLen; i++) {
				const p = sharedActiveGps[i], lx = (p % w) - bx0, ly = ((p / w) | 0) - by0;
				if (lx < sharedRowMin[ly]) sharedRowMin[ly] = lx;
				if (lx > sharedRowMax[ly]) sharedRowMax[ly] = lx;
				if (ly < sharedColMin[lx]) sharedColMin[lx] = ly;
				if (ly > sharedColMax[lx]) sharedColMax[lx] = ly;
			}
			let candLen = 0;
			for (let ly = 1; ly < bh - 1; ly++) {
				const xA = sharedRowMin[ly] + 1, xB = sharedRowMax[ly] - 1;
				if (xA > xB) continue;
				const gyOff = (by0 + ly) * w + bx0, rowOff = ly * bw;
				for (let lx = xA; lx <= xB; lx++) {
					if (ly <= sharedColMin[lx] || ly >= sharedColMax[lx]) continue;
					if (stampBuf[gyOff + lx] === myStamp) continue;
					const idx = rowOff + lx;
					sharedPocket[idx] = myStamp;
					sharedCand[candLen++] = idx;
				}
			}
			if (candLen > 0) {
				let qsp = 0;
				for (let i = 0; i < candLen; i++) {
					const idx = sharedCand[i], lx = idx % bw, ly = (idx - lx) / bw;
					const gp = (by0 + ly) * w + (bx0 + lx);
					const openLeft = stampBuf[gp - 1] !== myStamp && sharedPocket[idx - 1] !== myStamp;
					const openRight = stampBuf[gp + 1] !== myStamp && sharedPocket[idx + 1] !== myStamp;
					const openUp = stampBuf[gp - w] !== myStamp && sharedPocket[idx - bw] !== myStamp;
					const openDown = stampBuf[gp + w] !== myStamp && sharedPocket[idx + bw] !== myStamp;
					if (openLeft || openRight || openUp || openDown) {
						sharedExt[idx] = myStamp;
						sharedQ[qsp++] = idx;
					}
				}
				while (qsp > 0) {
					const idx = sharedQ[--qsp], lx = idx % bw, ly = (idx - lx) / bw;
					if (lx > 0 && sharedPocket[idx - 1] === myStamp && sharedExt[idx - 1] !== myStamp) { sharedExt[idx - 1] = myStamp; sharedQ[qsp++] = idx - 1; }
					if (lx + 1 < bw && sharedPocket[idx + 1] === myStamp && sharedExt[idx + 1] !== myStamp) { sharedExt[idx + 1] = myStamp; sharedQ[qsp++] = idx + 1; }
					if (ly > 0 && sharedPocket[idx - bw] === myStamp && sharedExt[idx - bw] !== myStamp) { sharedExt[idx - bw] = myStamp; sharedQ[qsp++] = idx - bw; }
					if (ly + 1 < bh && sharedPocket[idx + bw] === myStamp && sharedExt[idx + bw] !== myStamp) { sharedExt[idx + bw] = myStamp; sharedQ[qsp++] = idx + bw; }
				}
				const seenMark = ++visitCounter;
				for (let i = 0; i < candLen; i++) {
					const start = sharedCand[i];
					if (sharedExt[start] === myStamp || sharedVisit[start] === seenMark) continue;
					let psp = 0, pocketLen = 0, allHigher = true;
					sharedVisit[start] = seenMark; sharedQ[psp++] = start;
					while (psp > 0) {
						const idx = sharedQ[--psp], lx = idx % bw, ly = (idx - lx) / bw;
						sharedPocketList[pocketLen++] = idx;
						const gp = (by0 + ly) * w + (bx0 + lx), rid = regionOfPixel[gp];
						if (rid < 0 || orderRank[rid] <= rankFloor) allHigher = false;
						if (lx > 0 && sharedPocket[idx - 1] === myStamp && sharedExt[idx - 1] !== myStamp && sharedVisit[idx - 1] !== seenMark) { sharedVisit[idx - 1] = seenMark; sharedQ[psp++] = idx - 1; }
						if (lx + 1 < bw && sharedPocket[idx + 1] === myStamp && sharedExt[idx + 1] !== myStamp && sharedVisit[idx + 1] !== seenMark) { sharedVisit[idx + 1] = seenMark; sharedQ[psp++] = idx + 1; }
						if (ly > 0 && sharedPocket[idx - bw] === myStamp && sharedExt[idx - bw] !== myStamp && sharedVisit[idx - bw] !== seenMark) { sharedVisit[idx - bw] = seenMark; sharedQ[psp++] = idx - bw; }
						if (ly + 1 < bh && sharedPocket[idx + bw] === myStamp && sharedExt[idx + bw] !== myStamp && sharedVisit[idx + bw] !== seenMark) { sharedVisit[idx + bw] = seenMark; sharedQ[psp++] = idx + bw; }
					}
					if (allHigher) {
						for (let k = 0; k < pocketLen; k++) {
							const idx = sharedPocketList[k], lx = idx % bw, ly = (idx - lx) / bw;
							const fIdx = (ly + 1) * W + (lx + 1);
							field[fIdx] = 1;
							refined[fIdx] = 1;
							sharedActiveGps[activeLen++] = (by0 + ly) * w + (bx0 + lx);
						}
					}
				}
			}
		}

		if (underSteps > 0) {
			const safeCover = gp => {
				const nr = regionOfPixel[gp];
				if (!(nr >= 0 && orderRank[nr] > rankFloor)) return false;
				const x = gp % w, y = (gp - x) / w;
				if (x > 0) { const r2 = regionOfPixel[gp - 1]; if (stampBuf[gp - 1] !== myStamp && !(r2 >= 0 && orderRank[r2] > rankFloor)) return false; }
				if (x + 1 < w) { const r2 = regionOfPixel[gp + 1]; if (stampBuf[gp + 1] !== myStamp && !(r2 >= 0 && orderRank[r2] > rankFloor)) return false; }
				if (y > 0) { const r2 = regionOfPixel[gp - w]; if (stampBuf[gp - w] !== myStamp && !(r2 >= 0 && orderRank[r2] > rankFloor)) return false; }
				if (y + 1 < h) { const r2 = regionOfPixel[gp + w]; if (stampBuf[gp + w] !== myStamp && !(r2 >= 0 && orderRank[r2] > rankFloor)) return false; }
				return true;
			};
			let fStart = 0, fEnd = activeLen;
			for (let st = 0; st < underSteps; st++) {
				const curEnd = fEnd;
				for (let i = fStart; i < curEnd; i++) {
					const p = sharedActiveGps[i], gx = p % w, gy = (p - gx) / w;
					if (gx > 0) {
						const q = p - 1, qx = gx - 1 - bx0, qy = gy - by0;
						if (qx >= 0 && qx < bw && qy >= 0 && qy < bh) {
							const fIdx = (qy + 1) * W + (qx + 1);
							if (field[fIdx] < 0.5 && safeCover(q)) { field[fIdx] = 1; refined[fIdx] = 1; sharedActiveGps[fEnd++] = q; }
						}
					}
					if (gx + 1 < w) {
						const q = p + 1, qx = gx + 1 - bx0, qy = gy - by0;
						if (qx >= 0 && qx < bw && qy >= 0 && qy < bh) {
							const fIdx = (qy + 1) * W + (qx + 1);
							if (field[fIdx] < 0.5 && safeCover(q)) { field[fIdx] = 1; refined[fIdx] = 1; sharedActiveGps[fEnd++] = q; }
						}
					}
					if (gy > 0) {
						const q = p - w, qx = gx - bx0, qy = gy - 1 - by0;
						if (qx >= 0 && qx < bw && qy >= 0 && qy < bh) {
							const fIdx = (qy + 1) * W + (qx + 1);
							if (field[fIdx] < 0.5 && safeCover(q)) { field[fIdx] = 1; refined[fIdx] = 1; sharedActiveGps[fEnd++] = q; }
						}
					}
					if (gy + 1 < h) {
						const q = p + w, qx = gx - bx0, qy = gy + 1 - by0;
						if (qx >= 0 && qx < bw && qy >= 0 && qy < bh) {
							const fIdx = (qy + 1) * W + (qx + 1);
							if (field[fIdx] < 0.5 && safeCover(q)) { field[fIdx] = 1; refined[fIdx] = 1; sharedActiveGps[fEnd++] = q; }
						}
					}
				}
				if (fEnd === curEnd) break;
				fStart = curEnd;
			}
			activeLen = fEnd;
		}

		const sparse = activeLen * 8 < bw * bh;
		const cr = reg.r, cg = reg.g, cb = reg.b;
		const refineAt = (lx, ly) => {
			const gx = bx0 + lx, gy = by0 + ly, gp = gy * w + gx;
			const fIdx = (ly + 1) * W + (lx + 1);
			const inside = field[fIdx] >= 0.5;
			let touchesOther = false, touchesOur = false, extRid = -1, higherNeighbor = false;
			if (gx > 0) {
				if (lx > 0 && field[fIdx - 1] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp - 1]; if (nr >= 0) { extRid = nr; if (orderRank[nr] > rankFloor) higherNeighbor = true; } }
			}
			if (gx + 1 < w) {
				if (lx + 1 < bw && field[fIdx + 1] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp + 1]; if (nr >= 0) { extRid = nr; if (orderRank[nr] > rankFloor) higherNeighbor = true; } }
			}
			if (gy > 0) {
				if (ly > 0 && field[fIdx - W] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp - w]; if (nr >= 0) { extRid = nr; if (orderRank[nr] > rankFloor) higherNeighbor = true; } }
			}
			if (gy + 1 < h) {
				if (ly + 1 < bh && field[fIdx + W] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp + w]; if (nr >= 0) { extRid = nr; if (orderRank[nr] > rankFloor) higherNeighbor = true; } }
			}

			if (!inside && touchesOur) {
				const myRid = regionOfPixel[gp];
				if (myRid >= 0 && orderRank[myRid] > rankFloor) {
					refined[fIdx] = subpixelMdl && reg.count < 64 ? 0.58 : 0.82;
				} else if (myRid >= 0 && (subpixelMdl || isAA[gp])) {
					const er = regions[myRid].r, eg = regions[myRid].g, eb = regions[myRid].b;
					const vx = cr - er, vy = cg - eg, vz = cb - eb, v2 = vx * vx + vy * vy + vz * vz;
					if (subpixelMdl ? v2 > 1.5e-4 : v2 > 1e-4) {
						const ux = linR[gp] - er, uy = linG[gp] - eg, uz = linB[gp] - eb;
						const alpha = (ux * vx + uy * vy + uz * vz) / v2;
						if (subpixelMdl) {
							const rx = ux - alpha * vx, ry = uy - alpha * vy, rz = uz - alpha * vz;
							if (isAA[gp] || (rx * rx + ry * ry + rz * rz < 0.015 * v2 + 0.0008)) {
								refined[fIdx] = Math.max(0.01, Math.min(0.495, alpha));
							}
						} else {
							refined[fIdx] = Math.max(0.02, Math.min(0.49, alpha));
						}
					}
				}
			} else if (inside && touchesOther && !higherNeighbor && extRid >= 0 && (subpixelMdl || isAA[gp])) {
				const er = regions[extRid].r, eg = regions[extRid].g, eb = regions[extRid].b;
				const vx = cr - er, vy = cg - eg, vz = cb - eb, v2 = vx * vx + vy * vy + vz * vz;
				if (subpixelMdl ? v2 > 1.5e-4 : v2 > 1e-4) {
					const ux = linR[gp] - er, uy = linG[gp] - eg, uz = linB[gp] - eb;
					const alpha = (ux * vx + uy * vy + uz * vz) / v2;
					if (subpixelMdl) {
						const rx = ux - alpha * vx, ry = uy - alpha * vy, rz = uz - alpha * vz;
						if (isAA[gp] || (rx * rx + ry * ry + rz * rz < 0.015 * v2 + 0.0008)) {
							refined[fIdx] = Math.max(0.505, Math.min(0.99, alpha));
						}
					} else {
						refined[fIdx] = Math.max(0.51, Math.min(0.98, alpha));
					}
				}
			}
		};

		let touchedLen = 0, activeCellsLen = 0;
		if (sparse) {
			const vMark = ++visitCounter;
			for (let i = 0; i < activeLen; i++) {
				const p = sharedActiveGps[i], baseLx = (p % w) - bx0, baseLy = ((p / w) | 0) - by0;
				for (let dy = -1; dy <= 1; dy++) {
					const ly = baseLy + dy;
					if (ly < 0 || ly >= bh) continue;
					for (let dx = -1; dx <= 1; dx++) {
						const lx = baseLx + dx;
						if (lx < 0 || lx >= bw) continue;
						const fIdx = (ly + 1) * W + (lx + 1);
						if (sharedVisit[fIdx] !== vMark) {
							sharedVisit[fIdx] = vMark;
							sharedTouched[touchedLen++] = fIdx;
							refineAt(lx, ly);
						}
					}
				}
			}
			const cMark = ++visitCounter;
			for (let i = 0; i < touchedLen; i++) {
				const fIdx = sharedTouched[i];
				if (refined[fIdx] < 0.5) continue;
				const vx = fIdx % W, vy = (fIdx - vx) / W;
				const cy0 = vy > 0 ? vy - 1 : 0, cy1 = vy <= H - 2 ? vy : H - 2;
				const cx0 = vx > 0 ? vx - 1 : 0, cx1 = vx <= W - 2 ? vx : W - 2;
				for (let cy = cy0; cy <= cy1; cy++) {
					for (let cx = cx0; cx <= cx1; cx++) {
						const cIdx = cy * W + cx;
						if (sharedVisit[cIdx] !== cMark) {
							sharedVisit[cIdx] = cMark;
							sharedActiveCells[activeCellsLen++] = cIdx;
						}
					}
				}
			}
			if (activeCellsLen <= 64) {
				for (let i = 1; i < activeCellsLen; i++) {
					const v = sharedActiveCells[i];
					let j = i - 1;
					while (j >= 0 && sharedActiveCells[j] > v) { sharedActiveCells[j + 1] = sharedActiveCells[j]; j--; }
					sharedActiveCells[j + 1] = v;
				}
			} else {
				sharedActiveCells.subarray(0, activeCellsLen).sort();
			}
		} else {
			for (let ly = 0; ly < bh; ly++) for (let lx = 0; lx < bw; lx++) refineAt(lx, ly);
		}

		const rings = extractContours(refined, bw, bh, bx0, by0, 0.5, sparse ? sharedActiveCells : null, activeCellsLen);

		if (sparse) {
			for (let i = 0; i < activeLen; i++) {
				const p = sharedActiveGps[i], lx = (p % w) - bx0 + 1, ly = ((p / w) | 0) - by0 + 1;
				const fIdx = ly * W + lx;
				field[fIdx] = 0;
				refined[fIdx] = 0;
			}
			for (let i = 0; i < touchedLen; i++) {
				const fIdx = sharedTouched[i];
				field[fIdx] = 0;
				refined[fIdx] = 0;
			}
		} else {
			field.fill(0, 0, gridLen);
			refined.fill(0, 0, gridLen);
		}

		if (!rings.length) return null;
		let minX = w, minY = h, maxX = 0, maxY = 0;
		for (const ring of rings) {
			for (const [rx, ry] of ring) {
				if (rx < minX) minX = rx;
				if (rx > maxX) maxX = rx;
				if (ry < minY) minY = ry;
				if (ry > maxY) maxY = ry;
			}
		}
		if (rings.length === 1) {
			const fitted = fitRingCurves(rings[0], activeCfg.tolerance);
			const prim = recognizePrimitive(fitted.ring, fitted.corners);
			return {prim, subpaths: fitted.curves.length ? [fitted.curves] : [], bbox: [minX, minY, maxX, maxY]};
		}
		const subpaths = [];
		for (const ring of rings) {
			const fitted = fitRingCurves(ring, activeCfg.tolerance);
			if (fitted.curves.length) subpaths.push(fitted.curves);
		}
		return subpaths.length ? {prim: null, subpaths, bbox: [minX, minY, maxX, maxY]} : null;
	}

	const groupSmall = ordered.length > (splitComponents ? 1500 : 96);
	const pendingSmallByHex = new Map();

	function flushSmallBuckets() {
		for (const [hex, bucket] of pendingSmallByHex) {
			if (bucket.subpaths.length) emitShapeRecord(null, bucket.subpaths, hex, null, bucket.bbox);
		}
		pendingSmallByHex.clear();
	}

	for (let i = 0; i < ordered.length; i++) {
		if ((i & 31) === 0) report(0.72 + 0.26 * (i / ordered.length));
		const reg = ordered[i];
		if (reg === bgRegion) {
			emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], reg.hex, reg.gradFn, [0, 0, w, h]);
			continue;
		}
		const traced = traceSingleRegion(reg, i);
		if (!traced) continue;

		if (groupSmall && !reg.gradFn && !traced.prim && (reg.x1 - reg.x0) * (reg.y1 - reg.y0) < (subpixelMdl ? 36 : 144)) {
			let bucket = pendingSmallByHex.get(reg.hex);
			if (!bucket) {
				bucket = {subpaths: [], bbox: traced.bbox.slice()};
				pendingSmallByHex.set(reg.hex, bucket);
			} else {
				if (traced.bbox[0] < bucket.bbox[0]) bucket.bbox[0] = traced.bbox[0];
				if (traced.bbox[1] < bucket.bbox[1]) bucket.bbox[1] = traced.bbox[1];
				if (traced.bbox[2] > bucket.bbox[2]) bucket.bbox[2] = traced.bbox[2];
				if (traced.bbox[3] > bucket.bbox[3]) bucket.bbox[3] = traced.bbox[3];
			}
			for (const sp of traced.subpaths) bucket.subpaths.push(sp);
		} else {
			emitShapeRecord(traced.prim, traced.subpaths, reg.hex, reg.gradFn, traced.bbox);
		}
	}
	flushSmallBuckets();

	report(1);
	const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${origW}" height="${origH}" data-rapier-traced="1">${defsMarkup}${svgElements.join('')}</svg>`;
	return {svg, shapes: drawShapes, width: origW, height: origH, stats: {colors: K, shapes: svgElements.length, gradients: defs.length, mode: isPoster ? 'poster' : 'color', ...(modeKind && {kind: modeKind, size: modeSize})}};
}

export function trace(rgba, width, height, options = {}, onProgress = null) {
	return traceKernel(rgba, width, height, options, onProgress);
}

export function traceRgbaToSvg(rgba, width, height, options = {}, onProgress = null) {
	return traceKernel(rgba, width, height, options, onProgress);
}

export function svgTraceWorkerSource() {
	return `'use strict';
for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts']) {
	try { Object.defineProperty(self, key, {value: undefined, configurable: false, writable: false}); } catch (_) {}
}
const traceKernel = ${traceKernel.toString()};
self.onmessage = event => {
	const {id, rgba, width, height, options} = event.data || {};
	try {
		const data = rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray ? rgba : new Uint8Array(rgba);
		const result = traceKernel(data, width, height, options || {}, progress => {
			try { self.postMessage({id, progress}); } catch (_) {}
		});
		self.postMessage({id, ok: true, svg: result.svg, shapes: result.shapes, width: result.width, height: result.height, stats: result.stats});
	} catch (error) {
		self.postMessage({id, ok: false, error: String(error?.message || error)});
	}
};
`;
}
