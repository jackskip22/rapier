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
	const isPoster = mode === 'poster';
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
	const subpixelMdl = !modeKnob;
	const modeTune = modeKind ? TRACE_KINDS[modeKind][modeSize] : null;
	const baseCfg = subpixelMdl
		? (detailName === 'low' && rawOptions.detail === 'low'
			? {maxAutoColors: 10, mergeDe: 0.042, speck: 16, tolerance: 0.9, bilateralPasses: 2, sigmaR: 0.055, minGradArea: 180}
			: detailName === 'medium' && rawOptions.detail === 'medium'
				? {maxAutoColors: 22, mergeDe: 0.022, speck: 5, tolerance: 0.42, bilateralPasses: 1, sigmaR: 0.036, minGradArea: 120}
				: detailLevel === 1
					? {maxAutoColors: 96, mergeDe: 0.006, speck: 2, tolerance: 0.17, bilateralPasses: 1, sigmaR: 0.014, minGradArea: 96}
					: {
						maxAutoColors: Math.round(lerp(10, 96, detailLevel)),
						mergeDe: lerp(0.042, 0.006, detailLevel),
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
	if (detailCfg.crackFree || mode === 'line-art' || mode === 'poster') {
		for (let i = 0; i <= CBRT_N; i++) cbrtLut[i] = Math.cbrt(i / CBRT_N);
	}
	const fastCbrt = x => {
		if (x <= 0) return 0;
		if (x >= 1) return x === 1 ? 1 : Math.cbrt(x);
		const f = x * CBRT_N, idx = f | 0;
		return cbrtLut[idx] + (cbrtLut[idx + 1] - cbrtLut[idx]) * (f - idx);
	};
	const cbrtFn = (detailCfg.crackFree || mode === 'line-art' || mode === 'poster') ? fastCbrt : Math.cbrt;
	const linToSrgbByte = v => {
		const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
		return Math.max(0, Math.min(255, Math.round(c * 255)));
	};
	const hex2 = n => (n & 255).toString(16).padStart(2, '0');
	const rgbToHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);
	const joined = isPoster || mode === 'line-art';
	const GRID = joined ? 10 : 20;
	const fmt = n => String(Math.round(n * GRID) + 0);
	const wrapSvg = (vw, vh, sw, sh, defs, elements) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" width="${sw}" height="${sh}" data-rapier-traced="1">${defs}<g transform="scale(${String(1 / GRID).replace(/^0/, '')})"${joined ? '' : ' fill-rule="evenodd"'}>${elements.join('')}</g></svg>`;
	const pathWriter = () => {
		let d = '', x = 0, y = 0, last = '';
		const put = (command, ...values) => {
			let s = command === last ? '' : command;
			for (const v of values) s += v < 0 || s === command ? v : ` ${v}`;
			d += s;
			last = command;
		};
		return {
			move([px, py]) { x = Math.round(px * GRID); y = Math.round(py * GRID); last = ''; put('M', x, y); last = ''; },
			curve(a, b, c, e) {
				const ex = Math.round(e[0] * GRID), ey = Math.round(e[1] * GRID), dx = ex - x, dy = ey - y;
				const chord = len2(sub2(e, a));
				const offB = chord > 1e-6 ? Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				const offC = chord > 1e-6 ? Math.abs((c[0] - a[0]) * (e[1] - a[1]) - (c[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				if (offB < 0.09 && offC < 0.09) { if (!dy) { if (dx) put('h', dx); } else if (!dx) put('v', dy); else put('l', dx, dy); }
				else {
					const v = [Math.round(b[0] * GRID) - x, Math.round(b[1] * GRID) - y, Math.round(c[0] * GRID) - x, Math.round(c[1] * GRID) - y, dx, dy];
					if (v.some(Boolean)) put('c', ...v);
				}
				x = ex; y = ey;
			},
			close() { d += 'z'; last = ''; },
			toString: () => d,
		};
	};

	const linR = new Float32Array(total), linG = new Float32Array(total), linB = new Float32Array(total);
	const labL = new Float32Array(total), labA = new Float32Array(total), labB = new Float32Array(total);
	const opaque = new Uint8Array(total);
	let opaqueCount = 0, exactSameNeighbors = 0, neighborPairs = 0;

	const veil = new Float32Array(total).fill(1), shadows = [], shaded = new Uint8Array(total);
	if (mode === 'color' && subpixelMdl) (() => {
		const even = new Uint8Array(total), alpha = p => workRgba[p * 4 + 3];
		const fades = p => {
			const x = p % w, a = alpha(p);
			return a > 9 && a < 250 && x > 0 && x < w - 1 && p >= w && p < total - w && [-w, -1, 1, w].every(d => alpha(p + d) > 249 || Math.abs(alpha(p + d) - a) < 26);
		};
		for (let start = 0; start < total; start++) {
			if (shaded[start] || !fades(start)) continue;
			const pixels = [start];
			let least = 255, most = 0;
			shaded[start] = 1;
			for (let i = 0; i < pixels.length; i++) {
				const a = alpha(pixels[i]);
				least = Math.min(least, a); most = Math.max(most, a);
				for (const d of [-w, -1, 1, w]) if (!shaded[pixels[i] + d] && fades(pixels[i] + d)) { shaded[pixels[i] + d] = 1; pixels.push(pixels[i] + d); }
			}
			if (pixels.length > 100 && most - least > 20) shadows.push({pixels, most: most / 255}); else for (const p of pixels) shaded[p] = 2;
		}
		for (let p = 0; p < total; p++) if (shaded[p] === 2) shaded[p] = 0;
		if (shadows.length) workRgba = Uint8Array.from(workRgba);
		for (const shadow of shadows) {
			const under = new Float32Array(total), ink = [0, 1, 2].map(c => shadow.pixels.reduce((sum, p) => sum + workRgba[p * 4 + c] * alpha(p), 0) / shadow.pixels.reduce((sum, p) => sum + alpha(p), 0));
			for (const p of shadow.pixels) if (alpha(p) < 40 || ink.every((v, c) => Math.abs(workRgba[p * 4 + c] - v) < 3 + 765 / alpha(p))) under[p] = alpha(p) / 255;
			let rim = shadow.pixels.filter(p => under[p]);
			for (let step = 0; step < 3; step++) {
				const next = new Map();
				for (const p of rim) for (const d of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) { const q = p + d; if (q >= 0 && q < total && !under[q] && alpha(q) > 9 && alpha(q) < 250) next.set(q, Math.min(alpha(q) / 255, Math.max(next.get(q) || 0, under[p]))); }
				for (const [q, a] of next) under[q] = a;
				rim = [...next.keys()];
			}
			shadow.field = new Float32Array((w + 2) * (h + 2));
			const stands = [], put = (p, a) => { shadow.field[((p / w | 0) + 1) * (w + 2) + p % w + 1] = a; };
			for (let p = 0; p < total; p++) if (under[p] && under[p] < 1) {
				put(p, under[p]);
				for (const d of [-w, -1, 1, w]) if (alpha(p + d) > 249 && !under[p + d]) { under[p + d] = 1; stands.push(p + d); put(p + d, under[p]); }
			}
			const edge = stands.length;
			const faint = shadow.pixels.slice();
			for (let i = 0; i < faint.length; i++) for (const d of [-w, -1, 1, w]) { const q = faint[i] + d; if (q >= 0 && q < total && !shaded[q] && alpha(q) && alpha(q) < 10) { shaded[q] = 1; put(q, alpha(q) / 255); faint.push(q); } }
			for (let i = 0; i < stands.length; i++) { const p = stands[i], x = p % w; if (i >= edge) put(p, 1); for (const d of [x ? -1 : 0, x < w - 1 ? 1 : 0, p >= w ? -w : 0, p < total - w ? w : 0]) if (d && alpha(p + d) > 249 && !under[p + d]) { under[p + d] = 1; stands.push(p + d); } }
			for (let p = 0; p < total; p++) if (under[p] && under[p] < 1) {
				const a = alpha(p) / 255, covers = Math.max(0, (a - under[p]) / (1 - under[p]));
				let solid = -1, far = 9;
				if (covers > 0.02) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
					const x = p % w + dx, q = p + dy * w + dx;
					if (x >= 0 && x < w && q >= 0 && q < total && workRgba[q * 4 + 3] > 249 && dx * dx + dy * dy < far) { far = dx * dx + dy * dy; solid = q; }
				}
				for (let c = 0; c < 3; c++) if (solid >= 0) workRgba[p * 4 + c] = workRgba[solid * 4 + c];
				workRgba[p * 4 + 3] = Math.round(covers * 255);
			}
			for (let pass = 0; pass < 2; pass++) {
				const was = shadow.field.slice(), row = w + 2;
				for (let i = row + 1; i < was.length - row - 1; i++) {
					if (!was[i] || was[i] === 1) continue;
					let sum = 0, weight = 0;
					for (const [d, much] of [[0, 4], [-1, 2], [1, 2], [-row, 2], [row, 2], [-row - 1, 1], [-row + 1, 1], [row - 1, 1], [row + 1, 1]]) if (was[i + d] < 1) { sum += was[i + d] * much; weight += much; }
					shadow.field[i] = sum / weight;
				}
			}
			shadow.hex = '#' + ink.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
		}
		for (let y = 1; y + 1 < h; y++) for (let x = 1; x + 1 < w; x++) {
			const p = y * w + x, a = alpha(p);
			if (a > 7 && a < 250 && [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].every(d => Math.abs(alpha(p + d) - a) < 3)) even[p] = a;
		}
		if (even.some(Boolean)) for (let p = 0; p < total; p++) {
			if (alpha(p) > 249 || !alpha(p)) continue;
			const x = p % w, y = (p - x) / w;
			let level = even[p];
			if (!level) for (let ny = Math.max(0, y - 2); ny <= Math.min(h - 1, y + 2); ny++) for (let nx = Math.max(0, x - 2); nx <= Math.min(w - 1, x + 2); nx++) { const q = ny * w + nx, near = Math.max(even[q], alpha(q) > 249 ? 255 : 0); if (near > level) level = near; }
			if (level) veil[p] = level / 255;
		}
	})();
	for (let p = 0; p < total; p++) {
		const o = p * 4, a = workRgba[o + 3];
		if (a < (veil[p] < 1 ? 127 * veil[p] : 96)) continue;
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

	function lightOf(spots) {
		const n = spots.length;
		if (n < 6) return null;
		const mean = of => spots.reduce((sum, s) => sum + of(s), 0) / n, mx = mean(s => s.x), my = mean(s => s.y), mid = [0, 1, 2].map(c => mean(s => s.rgb[c]));
		let xx = 0, xy = 0, yy = 0, gx = 0, gy = 0, all = 0;
		const lum = v => (v[0] - mid[0]) * 0.3 + (v[1] - mid[1]) * 0.6 + (v[2] - mid[2]) * 0.1;
		for (const s of spots) { const x = s.x - mx, y = s.y - my, v = lum(s.rgb); xx += x * x; xy += x * y; yy += y * y; gx += x * v; gy += y * v; all += v * v; }
		const det = xx * yy - xy * xy;
		if (Math.abs(det) < 1) return null;
		const ax = (gx * yy - gy * xy) / det, ay = (gy * xx - gx * xy) / det, steep = Math.hypot(ax, ay);
		if (steep * Math.hypot(w, h) < 9 || (ax * gx + ay * gy) / all < 0.7) return null;
		const ux = ax / steep, uy = ay / steep, along = spots.map(s => (s.x - mx) * ux + (s.y - my) * uy);
		const ends = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => (x - mx) * ux + (y - my) * uy), from = Math.min(...ends), to = Math.max(...ends);
		const color = t => [0, 1, 2].map(c => {
			let k = 0, st = 0, sv = 0, stt = 0, stv = 0;
			spots.forEach((s, i) => { const much = Math.max(0.05, 1 - Math.abs(along[i] - t) / (to - from) * 1.6), d = along[i] - t; k += much; st += d * much; sv += s.rgb[c] * much; stt += d * d * much; stv += d * s.rgb[c] * much; });
			return Math.max(0, Math.min(255, Math.round((sv * stt - st * stv) / (k * stt - st * st))));
		});
		const stops = [0, 0.5, 1].map(t => `<stop offset="${t * 100}%" stop-color="#${color(from + t * (to - from)).map(v => v.toString(16).padStart(2, '0')).join('')}"/>`).join('');
		return gid => `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${fmt(mx + from * ux)}" y1="${fmt(my + from * uy)}" x2="${fmt(mx + to * ux)}" y2="${fmt(my + to * uy)}">${stops}</linearGradient>`;
	}
	let pageLight = null;
	if (subpixelMdl && (mode === 'color' || isPoster) && opaqueCount === total && exactSameNeighbors < neighborPairs * 0.5) (() => {
		const size = 24, across = Math.ceil(w / size), down = Math.ceil(h / size), tiles = [];
		const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
		for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
			const pixels = [];
			for (let y = ty * size; y < Math.min(h, (ty + 1) * size); y += 2) for (let x = tx * size; x < Math.min(w, (tx + 1) * size); x += 2) pixels.push(y * w + x);
			const bright = pixels.sort((a, b) => labL[b] - labL[a]).slice(0, Math.ceil(pixels.length * 0.6));
			tiles.push([labL, labA, labB].map(of => middle(bright.map(p => of[p]))));
		}
		const page = [0, 1, 2].map(c => middle(tiles.map(t => t[c])));
		const off = (l, a, b, of) => Math.hypot(l - of[0], a - of[1], b - of[2]);
		if (page[0] < 0.75 || Math.hypot(page[1], page[2]) > 0.09) return;
		const plain = tiles.map(t => off(...t, page) < 0.12);
		if (plain.filter(Boolean).length < tiles.length * 0.8) return;
		const at = (x, y) => {
			const fx = Math.max(0, Math.min(across - 1, (x + 0.5) / size - 0.5)), fy = Math.max(0, Math.min(down - 1, (y + 0.5) / size - 0.5)), out = [0, 0, 0];
			const x0 = Math.floor(fx), y0 = Math.floor(fy);
			for (const [tx, ty, much] of [[x0, y0, (1 - fx + x0) * (1 - fy + y0)], [x0 + 1, y0, (fx - x0) * (1 - fy + y0)], [x0, y0 + 1, (1 - fx + x0) * (fy - y0)], [x0 + 1, y0 + 1, (fx - x0) * (fy - y0)]]) {
				if (!much) continue;
				const k = ty * across + tx, tile = plain[k] ? tiles[k] : page;
				for (let c = 0; c < 3; c++) out[c] += tile[c] * much;
			}
			return out;
		};
		const away = new Float32Array(total);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * w + x; away[p] = off(labL[p], labA[p], labB[p], at(x, y)); }
		const usual = away.slice().sort(), grain = Math.max(0.012, Math.min(0.06, usual[total >> 1] * 3.5));
		let colored = 0, marked = 0;
		for (let p = 0; p < total; p++) if (away[p] > grain) { marked++; if (Math.hypot(labA[p] - page[1], labB[p] - page[2]) > 0.07) colored++; }
		if (colored < total * 0.001 || marked > total * 0.5) return;
		const ink = new Uint8Array(total);
		for (let start = 0; start < total; start++) {
			if (ink[start] || away[start] <= grain) continue;
			const bit = [start];
			let most = 0;
			ink[start] = 1;
			for (let i = 0; i < bit.length; i++) {
				const p = bit[i], x = p % w, y = (p - x) / w;
				most = Math.max(most, away[p]);
				for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) { const q = ny * w + nx; if (!ink[q] && away[q] > grain) { ink[q] = 1; bit.push(q); } }
			}
			if (most < grain * 2.5 || bit.length < 4) for (const p of bit) ink[p] = 2;
		}
		const told = new Uint8Array(total);
		for (let start = 0; start < total; start++) {
			if (told[start] || ink[start] !== 1) continue;
			const bit = [start];
			told[start] = 1;
			for (let i = 0; i < bit.length; i++) { const p = bit[i], x = p % w; for (const d of [x ? -1 : 0, x < w - 1 ? 1 : 0, p >= w ? -w : 0, p < total - w ? w : 0]) if (d && ink[p + d] === 1 && !told[p + d]) { told[p + d] = 1; bit.push(p + d); } }
			if (bit.length < 5) for (const p of bit) told[p] = 2;
		}
		for (let y = 2; y + 2 < h; y++) for (let x = 2; x + 2 < w; x++) if (told[y * w + x] === 2) {
			let beside = 0;
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (told[(y + dy) * w + x + dx] === 1) beside++;
			if (beside > 4) ink[y * w + x] = 2;
		}
		const own = Uint8Array.from(workRgba);
		workRgba = Uint8Array.from(workRgba);
		for (let y = 1; y + 1 < h; y++) for (let x = 1; x + 1 < w; x++) {
			const p = y * w + x, ring = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].map(d => p + d).filter(q => ink[q] === 1 && away[q] > 0.12);
			if (ring.length < 7) continue;
			const mean = [labL, labA, labB].map(of => ring.reduce((sum, q) => sum + of[q], 0) / ring.length);
			if (ring.filter(q => off(labL[q], labA[q], labB[q], mean) > 0.05).length > 1 || off(labL[p], labA[p], labB[p], mean) < 0.004) continue;
			for (let c = 0; c < 3; c++) workRgba[p * 4 + c] = Math.round(ring.reduce((sum, q) => sum + own[q * 4 + c], 0) / ring.length);
			ink[p] = 1;
		}
		const spots = [], paper = [0, 0, 0];
		for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
			const sum = [0, 0, 0];
			let count = 0, sx = 0, sy = 0;
			for (let y = ty * size; y < Math.min(h, (ty + 1) * size); y++) for (let x = tx * size; x < Math.min(w, (tx + 1) * size); x++) if (ink[y * w + x] !== 1) { const o = (y * w + x) * 4; count++; sx += x + 0.5; sy += y + 0.5; for (let c = 0; c < 3; c++) sum[c] += workRgba[o + c]; }
			if (count > size * size / 4) spots.push({x: sx / count, y: sy / count, rgb: sum.map(v => v / count), count});
		}
		const papers = spots.reduce((sum, s) => sum + s.count, 0);
		for (const s of spots) for (let c = 0; c < 3; c++) paper[c] += s.rgb[c] * s.count / papers;
		const even = tiles.filter((t, k) => plain[k] && off(...t, page) > 0.02 + grain * 0.6).length < tiles.length * 0.04;
		if (!even && !(pageLight = lightOf(spots))) { workRgba = own; return; }
		for (let c = 0; c < 3; c++) paper[c] = Math.round(paper[c]);
		if (!even) for (let p = 0; p < total; p++) if (ink[p] === 1) {
			const l = at(p % w, (p / w) | 0)[0] / page[0];
			for (let c = 0; c < 3; c++) workRgba[p * 4 + c] = Math.min(255, Math.round(workRgba[p * 4 + c] / l));
		}
		const v = (p, c) => workRgba[p * 4 + c] - paper[c], hard = new Float32Array(total), marks = [];
		for (let p = 0; p < total; p++) if (ink[p] === 1) { hard[p] = Math.hypot(v(p, 0), v(p, 1), v(p, 2)); marks.push(p); }
		const about = (p, reach, each) => {
			const x = p % w, y = (p - x) / w;
			for (let ny = Math.max(0, y - reach); ny <= Math.min(h - 1, y + reach); ny++) for (let nx = Math.max(0, x - reach); nx <= Math.min(w - 1, x + reach); nx++) each(ny * w + nx);
		};
		const cores = [];
		for (const p of marks) {
			let most = 0;
			about(p, 1, q => { most = Math.max(most, hard[q]); });
			if (hard[p] < most * 0.88 || hard[p] < 30) continue;
			const mean = [0, 0, 0];
			let count = 0, full = 0;
			about(p, 1, q => { if (hard[q] >= most * 0.75) { count++; for (let c = 0; c < 3; c++) mean[c] += v(q, c); } });
			for (let c = 0; c < 3; c++) mean[c] /= count;
			about(p, 2, q => { if (ink[q] === 1 && Math.hypot(v(q, 0) - mean[0], v(q, 1) - mean[1], v(q, 2) - mean[2]) < 42) full++; });
			cores.push({p, mean, strong: Math.hypot(...mean), solid: full > 21, ink: -1});
		}
		const inks = [], far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
		const between = (of, a, b) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], t = Math.max(0, Math.min(1, ((of[0] - a[0]) * d[0] + (of[1] - a[1]) * d[1] + (of[2] - a[2]) * d[2]) / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1))); return [t, far(of, [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t])]; };
		const none = [0, 0, 0];
		for (const solid of [true, false]) {
			let left = cores.filter(core => core.solid === solid && (solid || !inks.some(k => between(core.mean, none, k)[1] < 45)));
			const least = Math.max(solid ? 20 : 12, cores.length * 0.004);
			while (left.length >= least && inks.length < 12) {
				let best = null;
				for (let i = 0; i < left.length; i += Math.max(1, Math.floor(left.length / 60))) { const seed = left[i], score = left.reduce((sum, core) => sum + (far(core.mean, seed.mean) < 34 ? core.strong : 0), 0); if (!best || score > best.score) best = {score, mean: seed.mean}; }
				let color = best.mean;
				for (let pass = 0; pass < 3; pass++) { const close = left.filter(core => far(core.mean, color) < 38); if (!close.length) break; const top = solid ? close : close.sort((a, b) => b.strong - a.strong).slice(0, Math.ceil(close.length / 2)); color = [0, 1, 2].map(c => top.reduce((sum, core) => sum + core.mean[c], 0) / top.length); }
				const taken = left.filter(core => (solid ? far(core.mean, color) : between(core.mean, none, color)[1]) < 40);
				if (taken.length >= least && (solid || taken.length > cores.length * 0.01 || inks.every(k => between(color, none, k)[1] > 60))) inks.push(color);
				if (!taken.length) break;
				for (const core of taken) core.ink = inks.length;
				left = left.filter(core => core.ink < 0);
			}
		}
		if (!inks.length) { workRgba = own; pageLight = null; return; }
		const label = new Int8Array(total).fill(-1);
		for (const core of cores) { let least = Infinity; inks.forEach((k, i) => { const [t, d] = between(core.mean, none, k), cost = d + (1 - t) * (core.solid ? 60 : 12); if (cost < least) { least = cost; label[core.p] = i; } }); }
		const share = new Map(), crumbs = new Map();
		let missed = 0;
		for (const p of marks) {
			const votes = inks.map(() => 0), x = p % w, y = (p - x) / w;
			about(p, 3, q => { if (label[q] >= 0) votes[label[q]] += hard[q] / (1 + (q % w - x) ** 2 + ((q / w | 0) - y) ** 2); });
			const top = votes.map((much, i) => i).sort((a, b) => votes[b] - votes[a]), a = top[0], of = [v(p, 0), v(p, 1), v(p, 2)];
			if (!votes[a]) { share.set(p, none); missed += hard[p] > 40 ? 1 : 0; continue; }
			let [t, d] = between(of, none, inks[a]), from = none, to = inks[a];
			if (top.length > 1 && votes[top[1]] > votes[a] * 0.15) for (const [f, g] of [[none, inks[top[1]]], [inks[a], inks[top[1]]]]) { const [t2, d2] = between(of, f, g); if (d2 + 6 < d) { t = t2; d = d2; from = f; to = g; } }
			if (d > 60) missed++;
			t = t > 0.86 ? 1 : t < 0.1 ? 0 : t;
			share.set(p, [0, 1, 2].map(c => from[c] + (to[c] - from[c]) * t));
		}
		if (missed > marks.length * 0.08) { workRgba = own; pageLight = null; return; }
		if (rawOptions.detail !== 'high') {
			const most = inks.map(k => Math.hypot(...k)), full = new Uint8Array(total), was = new Uint8Array(total);
			for (const [p, much] of share) { const strong = Math.hypot(...much); if (strong && most.some((all, i) => strong > all * 0.5 && between(much, none, inks[i])[1] < 20)) full[p] = 1; }
			for (let start = 0; start < total; start++) {
				if (was[start]) continue;
				const bit = [start], kind = full[start];
				was[start] = 1;
				for (let i = 0; i < bit.length; i++) { const p = bit[i], x = p % w; for (const d of [x ? -1 : 0, x < w - 1 ? 1 : 0, p >= w ? -w : 0, p < total - w ? w : 0]) if (d && !was[p + d] && full[p + d] === kind) { was[p + d] = 1; bit.push(p + d); } }
				if (bit.length > 6) continue;
				let other = 0, all = 0, beside = none;
				about(start, 3, q => { all++; if (full[q] !== kind) other++; });
				if (!kind) {
					if (other < all * 0.6) continue;
					about(start, 3, q => { if (full[q] && Math.hypot(...share.get(q)) > Math.hypot(...beside)) beside = share.get(q); });
				} else {
					let ink = 0;
					const mine = new Set(bit);
					about(start, 3, q => { if (full[q] && !mine.has(q)) ink++; });
					if (ink < all * 0.25) continue;
				}
				for (const p of bit) { share.set(p, beside); crumbs.set(p, beside); }
			}
			const broad = new Uint8Array(total);
			for (const core of cores) if (core.solid) about(core.p, 4, q => { broad[q] = 1; });
			{
				const even = [];
				let edge = 0, frayed = 0;
				for (let p = 0; p < total; p++) {
					if (!broad[p]) continue;
					const ring = [];
					let mixed = 0, inkThere = null;
					about(p, 1, q => { const much = share.get(q) || none, strong = Math.hypot(...much); ring.push([strong, much]); if (strong > 30) { inkThere ??= much; const size = Math.hypot(...inkThere); if (much.reduce((sum, v, c) => sum + v * inkThere[c], 0) < 0.97 * strong * size) mixed = 1; } });
					if (!inkThere || mixed || ring.length < 9) continue;
					ring.sort((a, b) => a[0] - b[0]);
					const now = Math.hypot(...(share.get(p) || none)), top = ring[8][0];
					if (ring[0][0] < top * 0.5) edge++;
					if (Math.abs(ring[4][0] - now) > top * 0.35) frayed++;
					even.push([p, ring[4][1]]);
				}
				if (frayed > edge * 0.12) for (const [p, much] of even) { share.set(p, much); crumbs.set(p, much); }
			}
		}
		for (const [p, much] of crumbs) ink[p] = Math.hypot(...much) ? 1 : 2;
		for (let p = 0; p < total; p++) {
			const much = ink[p] === 1 ? share.get(p) : none;
			for (let c = 0; c < 3; c++) workRgba[p * 4 + c] = Math.max(0, Math.min(255, Math.round(paper[c] + much[c])));
			linR[p] = srgbToLin[workRgba[p * 4]]; linG[p] = srgbToLin[workRgba[p * 4 + 1]]; linB[p] = srgbToLin[workRgba[p * 4 + 2]];
			const l = cbrtFn(0.4122214708 * linR[p] + 0.5363325363 * linG[p] + 0.0514459929 * linB[p]), m = cbrtFn(0.2119034982 * linR[p] + 0.6806995451 * linG[p] + 0.1073969566 * linB[p]), s = cbrtFn(0.0883024619 * linR[p] + 0.2817188376 * linG[p] + 0.6299787005 * linB[p]);
			labL[p] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s; labA[p] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s; labB[p] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
		}
		exactSameNeighbors = 0;
		for (let p = 1; p < total; p++) if (p % w && workRgba[p * 4] === workRgba[p * 4 - 4] && workRgba[p * 4 + 1] === workRgba[p * 4 - 3] && workRgba[p * 4 + 2] === workRgba[p * 4 - 2]) exactSameNeighbors++;
	})();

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
	const p999ChromaSpread = spreadBuf[Math.min(sampleLen - 1, Math.floor(sampleLen * 0.999))] || 0;
	const p02L = sampleL[Math.floor(sampleLen * 0.02)] || 0;
	const p98L = sampleL[Math.min(sampleLen - 1, Math.floor(sampleLen * 0.98))] || 1;
	const flatGraphicRatio = neighborPairs > 0 ? exactSameNeighbors / neighborPairs : 0;
	const forcedInkMode = detailCfg.inkMode || null;

	const mixR = new Float32Array(total), mixG = new Float32Array(total), mixB = new Float32Array(total);
	for (let p = 0; p < total; p++) { mixR[p] = workRgba[p * 4] / 255; mixG[p] = workRgba[p * 4 + 1] / 255; mixB[p] = workRgba[p * 4 + 2] / 255; }
	const near = (p, reach, visit) => {
		const x = p % w, y = (p - x) / w;
		for (let ny = Math.max(0, y - reach); ny <= Math.min(h - 1, y + reach); ny++) {
			for (let nx = Math.max(0, x - reach); nx <= Math.min(w - 1, x + reach); nx++) if (opaque[ny * w + nx]) visit(ny * w + nx, (nx - x) ** 2 + (ny - y) ** 2);
		}
	};
	const blend = [0, 0, 0];
	const blendOf = (p, a, b) => {
		const vx = mixR[b] - mixR[a], vy = mixG[b] - mixG[a], vz = mixB[b] - mixB[a], v2 = vx * vx + vy * vy + vz * vz;
		const ux = mixR[p] - mixR[a], uy = mixG[p] - mixG[a], uz = mixB[p] - mixB[a];
		const t = v2 ? (ux * vx + uy * vy + uz * vz) / v2 : 0;
		blend[0] = t; blend[1] = (ux - t * vx) ** 2 + (uy - t * vy) ** 2 + (uz - t * vz) ** 2; blend[2] = v2;
		return blend;
	};
	const flatArt = subpixelMdl && mode === 'color' && requestedColors === 'auto' && flatGraphicRatio > 0.3 ? (() => {
		const colorOf = p => (workRgba[p * 4] << 16 | workRgba[p * 4 + 1] << 8 | workRgba[p * 4 + 2]) + Math.round(255 - veil[p] * 255) * 16777216, seen = new Map();
		for (let p = 0; p < total; p++) {
			if (!opaque[p]) continue;
			const c = colorOf(p), rec = seen.get(c) || {c, p, count: 0, blocks: 0};
			if (!rec.count) seen.set(c, rec);
			rec.count++;
			const x = p % w;
			if (x && x + 1 < w && p >= w && p + w < total && [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].every(d => opaque[p + d] && colorOf(p + d) === c)) rec.blocks++;
		}
		const apart = (a, b) => Math.hypot(labL[a] - labL[b], labA[a] - labA[b], labB[a] - labB[b], veil[a] - veil[b]);
		const seeds = [], own = new Int16Array(total).fill(-1), indexOf = new Map();
		for (const rec of [...seen.values()].filter(r => r.blocks).sort((a, b) => b.count - a.count)) {
			const like = seeds.findIndex(p => apart(p, rec.p) < (rec.blocks > rec.count / 2 ? 0.004 : 0.009));
			indexOf.set(rec.c, like < 0 ? seeds.push(rec.p) - 1 : like);
			if (seeds.length > 48) return null;
		}
		const blended = new Uint8Array(total), second = new Int16Array(total).fill(-1), share = new Float32Array(total), queue = [];
		let left = 0;
		for (let p = 0; p < total; p++) if (opaque[p]) { 
			let k = indexOf.get(colorOf(p));
			if (k == null && workRgba[p * 4 + 3] < 255) for (let i = 0; i < seeds.length; i++) if (apart(p, seeds[i]) < 0.06 && (k == null || apart(p, seeds[i]) < apart(p, seeds[k]))) k = i;
			if (k == null) left++; else own[p] = k;
		}
		const flatSeeds = seeds.length, soft = [], reached = new Uint8Array(total);
		for (let start = 0; start < total; start++) {
			if (!opaque[start] || own[start] >= 0 || reached[start]) continue;
			let lonely = true;
			near(start, 2, (q, d) => { if (own[q] >= 0 || (d < 3 && apart(start, q) > 0.04)) lonely = false; });
			if (!lonely) continue;
			const area = [start];
			reached[start] = 1;
			for (let i = 0; i < area.length; i++) near(area[i], 1, q => { if (own[q] < 0 && !reached[q] && apart(q, area[i]) < 0.03) { reached[q] = 1; area.push(q); } });
			if (area.length > 200) for (const p of area) soft.push(p);
		}
		if (soft.length > opaqueCount * 0.1) return null;
		if (soft.length) {
			const shades = new Map();
			for (const p of soft) {
				const key = [labL[p], labA[p], labB[p]].map(v => Math.round(v / 0.025)).join();
				shades.get(key)?.push(p) ?? shades.set(key, [p]);
			}
			if (seeds.length + shades.size > 120) return null;
			for (const pixels of shades.values()) {
				const k = seeds.push(pixels[pixels.length >> 1]) - 1;
				for (const p of pixels) own[p] = k;
			}
			left -= soft.length;
		}
		const shadeCount = seeds.length - flatSeeds;
		const found = new Map(), settle = p => near(p, 1, q => { if (own[q] < 0) queue.push(q); });
		const striped = (p, a, b) => {
			let lo = 1, hi = 0;
			for (const mix of [mixR, mixG, mixB]) {
				const span = mix[b] - mix[a], t = (mix[p] - mix[a]) / span;
				if (Math.abs(span) < 0.1) { if (Math.abs(mix[p] - mix[a]) > 0.12) return false; continue; }
				lo = Math.min(lo, t); hi = Math.max(hi, t);
			}
			return lo > -0.03 && hi < 1.03 && hi - lo < 0.75;
		};
		let toRight = 0, colored = 0;
		for (let p = 1; p + 1 < total; p++) {
			const warm = mixR[p] - mixB[p], darker = mixG[p + 1] - mixG[p - 1];
			if (own[p] < 0 && opaque[p] && Math.abs(warm) > 0.1 && Math.abs(darker) > 0.2) { colored++; if (warm * darker < 0) toRight++; }
		}
		const fringed = colored > 100 && (toRight > colored * 0.8 || toRight < colored * 0.2);
		const pairOf = (p, extra = []) => {
			found.clear();
			near(p, 2, (q, d) => { for (const k of [own[q], second[q]]) if (k >= 0 && !(found.get(k) <= d)) found.set(k, d); });
			for (const k of extra) if (!found.has(k)) found.set(k, 9);
			const list = [...found];
			let best = Infinity, pair = null;
			for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
				const a = seeds[list[i][0]], b = seeds[list[j][0]], [t, off, v2] = blendOf(p, a, b), cost = off + 0.00002 * (list[i][1] + list[j][1]);
				if (t < -0.02 || t > 1.02 || (off > 0.0012 * v2 + 0.00005 && !(fringed && v2 > 0.1 && striped(p, a, b))) || cost >= best) continue;
				best = cost;
				pair = t < 0.5 ? [list[i][0], list[j][0], t] : [list[j][0], list[i][0], 1 - t];
			}
			return pair;
		};
		const spread = () => {
			while (queue.length) {
				const p = queue.pop();
				if (own[p] >= 0) continue;
				const pair = pairOf(p);
				if (!pair) continue;
				[own[p], second[p], share[p]] = pair;
				blended[p] = 1;
				left--;
				settle(p);
			}
		};
		for (let p = 0; p < total; p++) if (opaque[p] && own[p] < 0) queue.push(p);
		spread();
		if (left > opaqueCount * 0.25) return null;
		const patches = [], taken = new Uint8Array(total), addPatches = from => {
			const found = [];
			for (const start of from) {
				if (own[start] >= 0 || taken[start]) continue;
				const pixels = [start], sides = new Set();
				taken[start] = 1;
				for (let i = 0; i < pixels.length; i++) near(pixels[i], 1, q => {
					if (own[q] >= 0) sides.add(own[q]);
					else if (!taken[q]) { taken[q] = 1; pixels.push(q); }
				});
				for (const p of pixels) taken[p] = 0;
				let far = -1, peak = start;
				for (const p of pixels) {
					let d = Infinity;
					for (const k of sides) d = Math.min(d, apart(p, seeds[k]));
					if (d > far) { far = d; peak = p; }
				}
				for (const p of pixels) taken[p] = 1;
				if (far < 0.02) for (const p of pixels) {
					let k = -1;
					for (const side of sides) if (k < 0 || apart(p, seeds[side]) < apart(p, seeds[k])) k = side;
					own[p] = k < 0 ? 0 : k;
					blended[p] = 1;
				} else found.push({pixels, sides, far, peak});
			}
			for (const p of from) taken[p] = 0;
			for (const patch of found.sort((a, b) => a.far - b.far)) {
				let lo = 0, hi = patches.length;
				while (lo < hi) { const mid = (lo + hi) >> 1; if (patches[mid].far < patch.far) lo = mid + 1; else hi = mid; }
				patches.splice(lo, 0, patch);
			}
		};
		addPatches(Array.from({length: total}, (_, p) => p).filter(p => opaque[p] && own[p] < 0));
		while (patches.length) {
			const {pixels, sides, peak} = patches.pop(), alike = pixels.filter(p => apart(p, peak) < 0.02);
			let ink = -1, whole = 0;
			for (let k = 0; k < seeds.length; k++) {
				const pair = apart(peak, seeds[k]) < 0.009 ? [k] : pairOf(peak, [k, ...sides]);
				if (pair && pair[0] === k && (ink < 0 || apart(peak, seeds[k]) < apart(peak, seeds[ink]))) { ink = k; whole = 1 - (pair[2] ?? 0); }
			}
			if (seeds.length < 56 + shadeCount && (ink < 0 || (alike.length > 2 && apart(peak, seeds[ink]) > 0.12 && !(fringed && whole > 0.9)))) ink = seeds.push(peak) - 1;
			if (ink < 0) for (let k = ink = 0; k < seeds.length; k++) if (apart(peak, seeds[k]) < apart(peak, seeds[ink])) ink = k;
			for (const p of alike) {
				const pair = pairOf(p, [ink, ...sides]);
				own[p] = ink;
				blended[p] = 1;
				if (pair) { second[p] = pair[pair[0] === ink ? 1 : 0]; share[p] = pair[0] === ink ? pair[2] : 1 - pair[2]; }
				settle(p);
			}
			spread();
			const rest = pixels.filter(p => own[p] < 0);
			if (rest.length) addPatches(rest);
		}
		const holds = (p, k) => own[p] === k ? 1 - share[p] : second[p] === k ? share[p] : 0, thin = [];
		for (let p = 0; p < total; p++) {
			const k = second[p], x = p % w;
			if (k < 0 || own[p] === k || x === 0 || x === w - 1 || p < w || p >= total - w) continue;
			for (const d of [1, w]) {
				const c = share[p], a = holds(p - d, k), b = holds(p + d, k);
				if (own[p - d] !== k && own[p + d] !== k && c >= a && c > b && a + b <= c * 1.05 && a + b + c > 0.3) { thin.push(p); break; }
			}
		}
		const turnOver = p => { [own[p], second[p]] = [second[p], own[p]]; share[p] = 1 - share[p]; };
		thin.forEach(turnOver);
		const between = [];
		for (let p = w; p < total - w; p++) {
			const k = second[p], c = share[p], x = p % w;
			if (k >= 0 && own[p] !== k && c > 0.25 && x > 0 && x < w - 1 && [[1, w], [w, 1]].some(([d, e]) => own[p - d] === k && own[p + d] === k && holds(p - e, k) < c - 0.1 && holds(p + e, k) < c - 0.1)) between.push(p);
		}
		between.forEach(turnOver);
		const together = like => {
			const seen = new Uint8Array(total), all = [];
			for (let start = 0; start < total; start++) {
				if (seen[start] || !like(start)) continue;
				const bit = [start];
				seen[start] = 1;
				for (let i = 0; i < bit.length; i++) near(bit[i], 1, q => { if (!seen[q] && like(q)) { seen[q] = 1; bit.push(q); } });
				all.push(bit);
			}
			return all;
		};
		const pale = [], little = p => second[p] >= 0 && second[p] !== own[p] && share[p] > 0.05 && share[p] < 0.5;
		const alone = new Uint8Array(total);
		for (let p = 0; p < total; p++) if (little(p)) { alone[p] = 1; near(p, 2, q => { if (own[q] === second[p]) alone[p] = 0; }); }
		for (const bit of together(p => alone[p])) {
			if (bit.length < 16) continue;
			const peak = bit.slice().sort((a, b) => apart(b, seeds[own[b]]) - apart(a, seeds[own[a]]))[bit.length >> 1];
			if (apart(peak, seeds[own[peak]]) < 0.03 || bit.filter(p => apart(p, peak) < 0.02).length < bit.length * 0.8) continue;
			let k = pale.find(k => apart(seeds[k], peak) < 0.02);
			if (k == null) { if (seeds.length > 100) break; pale.push(k = seeds.push(peak) - 1); }
			const line = bit.filter(p => apart(p, peak) < 0.02);
			for (const p of line) own[p] = k;
			for (let i = 0; i < line.length; i++) near(line[i], 1, q => { if (own[q] !== k && little(q) && apart(q, peak) < 0.02) { own[q] = k; line.push(q); } });
			for (const p of line) { second[p] = -1; share[p] = 0; blended[p] = 0; }
		}
		if (pale.length) {
			const line = new Int16Array(total).fill(-1), fours = p => { const x = p % w; return [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p < total - w ? p + w : -1].filter(q => q >= 0); };
			for (let p = 0; p < total; p++) if (pale.includes(own[p])) line[p] = own[p];
			for (let pass = 0; pass < 3; pass++) for (let p = 0; p < total; p++) {
				if (line[p] >= 0 || own[p] < 0) continue;
				const beside = fours(p).find(q => line[q] >= 0);
				if (beside == null || apart(p, seeds[line[beside]]) > 0.05 || apart(p, seeds[line[beside]]) > 0.6 * Math.min(...fours(p).filter(q => line[q] < 0 && !blended[q]).map(q => apart(p, q)), 1)) continue;
				own[p] = line[p] = line[beside]; second[p] = -1; share[p] = 0; blended[p] = 0;
			}
			for (let p = 0; p < total; p++) {
				if (line[p] >= 0 || second[p] < 0) continue;
				const k = fours(p).map(q => line[q]).find(k => k >= 0);
				if (k == null) continue;
				const around = new Set(fours(p).filter(q => !blended[q]).map(q => own[q]));
				for (const [mine, other] of [[own, second], [second, own]]) if (!around.has(mine[p]) && other[p] !== k && apart(seeds[mine[p]], seeds[k]) < 0.1) {
					const ink = other[p], t = Math.max(0, Math.min(1, blendOf(p, seeds[k], seeds[ink])[0]));
					[own[p], second[p], share[p]] = t > 0.5 ? [ink, k, 1 - t] : [k, ink, t];
					break;
				}
			}
		}
		const like = seeds.map((b, k) => k < flatSeeds + shadeCount || pale.includes(k) ? [] : seeds.slice(0, flatSeeds).map((a, i) => apart(a, b) < 0.2 ? i : -1).filter(i => i >= 0));
		if (like.some(list => list.length)) {
			const seen = new Uint8Array(total);
			for (let start = 0; start < total; start++) {
				const to = own[start];
				if (seen[start] || to < 0 || !like[to].length) continue;
				const letter = [start];
				let many = 0;
				seen[start] = 1;
				for (let i = 0; i < letter.length && letter.length < 600; i++) near(letter[i], 1, q => { if (!seen[q] && (own[q] === to || blended[q] && like[to].includes(own[q]))) { seen[q] = 1; letter.push(q); } });
				const mixed = letter.filter(p => own[p] !== to);
				for (const p of letter) if (own[p] === to && share[p] < 0.02) many++;
				if (letter.length >= 600 || !mixed.length || mixed.filter(p => share[p] < 0.02).length > many) continue;
				for (const p of letter) near(p, 1, q => {
					const from = like[to].find(k => blended[q] && (own[q] === k || second[q] === k));
					if (from == null) return;
					const other = own[q] === from ? second[q] : own[q];
					if (other < 0 || other === to) { own[q] = to; second[q] = -1; share[q] = 0; return; }
					const t = Math.max(0, Math.min(1, blendOf(q, seeds[other], seeds[to])[0]));
					[own[q], second[q], share[q]] = t >= 0.5 ? [to, other, 1 - t] : [other, to, t];
				});
			}
		}
		for (let p = 0; p + w + 1 < total; p++) {
			if (p % w === w - 1) continue;
			for (const [a, b, c, d] of [[p, p + w + 1, p + 1, p + w], [p + 1, p + w, p, p + w + 1]]) {
				const k = own[a];
				if (k < 0 || own[b] !== k || own[c] === k || own[d] === k) continue;
				const via = holds(c, k) >= holds(d, k) ? c : d;
				if (second[via] !== k || share[via] < 0.05) continue;
				let more = 0;
				near(via, 2, q => { more += own[q] === k ? 1 : -1; });
				if (more < 0) turnOver(via);
			}
		}
		return {seeds, own, blended, soft: k => k >= flatSeeds && k < flatSeeds + shadeCount};
	})() : null;
	const onPaper = subpixelMdl && p98ChromaSpread < 0.026 && p98AbsChroma < 0.065 && p98L - p02L > 0.24;
	if (onPaper && flatGraphicRatio < 0.3) Object.assign(detailCfg, {bilateralPasses: Math.max(3, detailCfg.bilateralPasses), sigmaR: Math.max(0.045, detailCfg.sigmaR), speck: Math.max(8, detailCfg.speck)});

	const isInkScene = Boolean(forcedInkMode) || (!flatArt && !['line-art', 'bw', 'coloring', 'silhouette'].includes(mode) && !(isPoster && (!onPaper || p999ChromaSpread >= 0.08 || flatGraphicRatio > 0.3)) && opaqueCount === total && (requestedColors === 2 ||
		(requestedColors === 'auto' && (subpixelMdl
			? onPaper && p999ChromaSpread < 0.08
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
	const len2 = a => Math.sqrt(a[0] * a[0] + a[1] * a[1]);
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

	function extractContours(field, bw, bh, bx0, by0, level = 0.5, activeCells = null, activeLen = 0, coverage = null) {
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
			const ux = x1 - x0, uy = y1 - y0, inner = a >= b ? 0 : 1, dir = inner ? 1 : -1;
			if (coverage && Math.max(a, b) >= 0.5) {
				const v = i => { const x = x0 + ux * i, y = y0 + uy * i; return x < 0 || y < 0 || x >= W || y >= H ? 0 : coverage[y * W + x]; };
				const inside = i => { const x = x0 + ux * i, y = y0 + uy * i; return x >= 0 && y >= 0 && x < W && y < H && field[y * W + x] >= 0.5; };
				let last = inner; while (last !== inner + 2 * dir && inside(last + dir)) last += dir;
				if (!inside(last + dir)) {
					let mass = 0, middle = 0;
					for (let i = Math.min(last, inner) - 1; i <= Math.max(last, inner) + 1; i++) { mass += v(i); middle += v(i) * i; }
					if (mass < 1.9) {
						const step = Math.max(0.01, Math.min(0.99, middle / mass - dir * mass / 2));
						edgePtX[k] = bx0 + x0 + ux * step - 0.5; edgePtY[k] = by0 + y0 + uy * step - 0.5;
						return;
					}
				}
			}
			const ca = coverage?.[y0 * W + x0], cb = coverage?.[y1 * W + x1], near = Math.abs(ca - 0.5) < Math.abs(cb - 0.5) ? 0 : 1, x = near ? x1 : x0, y = near ? y1 : y0;
			if (coverage && x > 0 && y > 0 && x < W - 1 && y < H - 1) {
				const f = (dx, dy) => coverage[(y + dy) * W + x + dx];
				let nx = f(1, -1) + 2 * f(1, 0) + f(1, 1) - f(-1, -1) - 2 * f(-1, 0) - f(-1, 1), ny = f(-1, 1) + 2 * f(0, 1) + f(1, 1) - f(-1, -1) - 2 * f(0, -1) - f(1, -1);
				const length = Math.hypot(nx, ny) || 1, c = near ? cb : ca, less = Math.min(c, 1 - c);
				nx /= length; ny /= length;
				const long = Math.max(Math.abs(nx), Math.abs(ny)), short = Math.min(Math.abs(nx), Math.abs(ny));
				const off = (less * 2 * long >= short ? (0.5 - less) * long : (long + short) / 2 - Math.sqrt(2 * long * short * less)) * (c > 0.5 ? -1 : 1);
				const along = x0 !== x1 ? nx : ny, step = (near ? 1 : 0) + (Math.abs(along) > 0.2 ? off / along : NaN);
				const sx = Math.abs(nx) >= Math.abs(ny) ? Math.sign(nx) : 0, sy = sx ? 0 : Math.sign(ny), straight = f(sx, sy) > 0.85 && f(-sx, -sy) < 0.15;
				if (straight && less > 0.02 && step >= 0 && step <= 1) { edgePtX[k] = bx0 + x0 + (x1 - x0) * step - 0.5; edgePtY[k] = by0 + y0 + (y1 - y0) * step - 0.5; return; }
			}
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

	const settleSum = new Float32Array((w + 8) * (h + 8) + 1);
	function settleRings(rings, covered, W, H, bx0, by0) {
		const loose = rings.filter(ring => {
			let around = 0, along = 0;
			ring.forEach((p, i) => { around += len2(sub2(ring[(i + 1) % ring.length], p)); });
			for (const side of ring.length < 8 ? [] : straightSides(ring, 0.077)) along += side.length;
			return along < around * 0.7;
		});
		if (!loose.length) return;
		for (let round = 0; round < 6; round++) {
			settleSum.fill(0, 0, W * H + 1);
			for (const ring of rings) for (let i = 0; i < ring.length; i++) {
				let [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length], dir = 1;
				if (y0 === y1) continue;
				if (y0 > y1) { [x0, y0, x1, y1] = [x1, y1, x0, y0]; dir = -1; }
				x0 += 1 - bx0; x1 += 1 - bx0; y0 += 1 - by0; y1 += 1 - by0;
				const slope = (x1 - x0) / (y1 - y0);
				let x = x0;
				for (let y = Math.floor(y0); y < y1; y++) {
					const dy = Math.min(y + 1, y1) - Math.max(y, y0), next = x + slope * dy, d = dy * dir, lo = Math.min(x, next), hi = Math.max(x, next);
					const from = Math.floor(lo), row = y * W;
					if (hi <= from + 1) {
						const mid = (lo + hi) / 2 - from;
						settleSum[row + from] += d * (1 - mid); settleSum[row + from + 1] += d * mid;
					} else {
						for (let c = from; c < hi; c++) {
							const a = Math.max(lo, c), b = Math.min(hi, c + 1), part = d * (b - a) / (hi - lo), mid = (a + b) / 2 - c;
							settleSum[row + c] += part * (1 - mid); settleSum[row + c + 1] += part * mid;
						}
					}
					x = next;
				}
			}
			let sign = 0;
			for (let y = 0; y < H; y++) { let sum = 0; for (let x = 0; x < W; x++) { sum += settleSum[y * W + x]; settleSum[y * W + x] = sum; sign += sum; } }
			sign = Math.sign(sign);
			for (const ring of loose) {
				const n = ring.length, moved = ring.map((p, i) => {
					if (p[0] <= 0 || p[1] <= 0 || p[0] >= w || p[1] >= h) return p;
					const a = ring[(i + n - 1) % n], b = ring[(i + 1) % n], tx = b[0] - a[0], ty = b[1] - a[1], length = Math.hypot(tx, ty) || 1, nx = -ty / length * sign, ny = tx / length * sign;
					let miss = 0;
					for (const r of [-0.35, 0.35]) { const at = Math.floor(p[1] + ny * r - by0 + 1) * W + Math.floor(p[0] + nx * r - bx0 + 1); miss += covered[at] - settleSum[at] * sign; }
					const push = Math.max(-0.25, Math.min(0.25, miss * 0.5));
					return [p[0] + nx * push + 0.1 * ((a[0] + b[0]) / 2 - p[0]), p[1] + ny * push + 0.1 * ((a[1] + b[1]) / 2 - p[1])];
				});
				for (let i = 0; i < n; i++) ring[i] = moved[i];
			}
		}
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
			const a = pts[lo], b = pts[hi], d = (isPoster && pts.length >= 5) ? 0 : Math.hypot(b[0] - a[0], b[1] - a[1]) / 3;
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
			if (maxLineOff <= tol * (isPoster ? 0.92 : 0.55)) {
				const dir = unit2([dxAB, dyAB]);
				const third = chord / 3;
				out.push([a, [a[0] + dir[0] * third, a[1] + dir[1] * third], [b[0] - dir[0] * third, b[1] - dir[1] * third], b]);
				return;
			}
		}
		if ((detailCfg.crackFree || mode === 'line-art' || mode === 'poster') && count > 96) {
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
		if (err <= tol2 * 16 && mode !== 'line-art' && !isPoster) {
			const maxIter = detailCfg.crackFree ? 4 : 5;
			for (let iter = 0; iter < maxIter; iter++) {
				for (let k = 1; k < count - 1; k++) u[k] = newtonStep(bez, pts[lo + k], u[k]);
				bez = generateBezierRange(pts, lo, hi, u, t1, t2);
				[err, split] = maxBezierErrorRange(pts, lo, hi, bez, u);
				if (err <= tol2) { out.push(bez); return; }
			}
		}
		const span = Math.max(1, Math.min(4, split - lo, hi - split)), prev = pts[split - span], next = pts[split + span];
		const center = unit2(sub2(prev, next));
		fitCubicSpan(pts, t1, center, tol, out, depth + 1, lo, split);
		fitCubicSpan(pts, [-center[0], -center[1]], t2, tol, out, depth + 1, split, hi);
	}

	let sideSums = new Float64Array(4096);
	function straightSides(ring, slack) {
		const n = ring.length, at = i => ring[i % n], N = 2 * n + 1;
		if (sideSums.length < 5 * N) sideSums = new Float64Array(10 * N);
		const sum = sideSums;
		for (let k = 0; k < 5; k++) sum[k * N] = 0;
		for (let i = 0; i < N - 1; i++) {
			const p = at(i), x = p[0], y = p[1];
			sum[i + 1] = sum[i] + x; sum[N + i + 1] = sum[N + i] + y;
			sum[2 * N + i + 1] = sum[2 * N + i] + x * x; sum[3 * N + i + 1] = sum[3 * N + i] + x * y; sum[4 * N + i + 1] = sum[4 * N + i] + y * y;
		}
		const lineOf = (i, j) => {
			const m = j - i + 1, x = (sum[j + 1] - sum[i]) / m, y = (sum[N + j + 1] - sum[N + i]) / m;
			const a = (sum[2 * N + j + 1] - sum[2 * N + i]) / m - x * x - (sum[4 * N + j + 1] - sum[4 * N + i]) / m + y * y, b = 2 * ((sum[3 * N + j + 1] - sum[3 * N + i]) / m - x * y);
			const h = Math.sqrt(a * a + b * b) || 1, p = at(i), q = at(j);
			let dx = Math.sqrt(Math.max(0, (1 + a / h) / 2)), dy = Math.sqrt(Math.max(0, (1 - a / h) / 2)) * (b < 0 ? -1 : 1);
			if (dx * (q[0] - p[0]) + dy * (q[1] - p[1]) < 0) { dx = -dx; dy = -dy; }
			return {x, y, dx, dy};
		};
		const straight = (i, j) => {
			const l = lineOf(i, j);
			for (let k = i; k <= j; k++) { const p = ring[k % n]; if (Math.abs((p[0] - l.x) * l.dy - (p[1] - l.y) * l.dx) > slack) return false; }
			return true;
		};
		const turnBehind = (i, dir, l, reach) => {
			let j = i, d = 0;
			while (d < reach && Math.abs(j - i) < n) { d += len2(sub2(at(j + dir + n), at(j + n))); j += dir; }
			const v = unit2(sub2(at(j + n), at(i + n)));
			return Math.acos(Math.max(-1, Math.min(1, dir * (v[0] * l.dx + v[1] * l.dy))));
		};
		const sides = [];
		for (let i = 0; i < n - 2;) {
			let good = i + 1, step = 2;
			while (good + step <= Math.min(n, i + n - 1) && straight(i, good + step)) { good += step; step *= 2; }
			for (; step >= 1; step >>= 1) if (good + step <= Math.min(n, i + n - 1) && straight(i, good + step)) good += step;
			const j = good, length = len2(sub2(at(j), at(i)));
			if (length >= 2.2 && j - i >= 3) {
				let l = lineOf(i, j);
				const reach = Math.max(1.6, Math.min(4, length / 2)), bend = 5 * 4 * slack * (length + reach) / (length * length);
				if (turnBehind(i, -1, l, reach) > bend && turnBehind(j, 1, l, reach) > bend) {
					let from = i, to = j;
					if (length > 4) {
						while (len2(sub2(at(from), at(i))) < 0.9) from++;
						while (len2(sub2(at(to), at(j))) < 0.9) to--;
						l = lineOf(from, to);
					}
					if (Math.abs(l.dx) * length < 0.1) { l.dx = 0; l.dy = Math.sign(l.dy); } else if (Math.abs(l.dy) * length < 0.1) { l.dy = 0; l.dx = Math.sign(l.dx); }
					sides.push({from: i, to: j, length, ...l});
					i = j;
					continue;
				}
			}
			i++;
		}
		return sides;
	}

	function fitRingCurves(outline, tol, spanTolFn = null) {
		const firstCorners = detectCorners(outline, 52, 1.75), n = outline.length;
		const start = firstCorners[0] || 0, rawRing = start ? outline.slice(start).concat(outline.slice(0, start)) : outline;
		const cornerIndices = firstCorners.map(i => i - start), cornerSet = new Set(cornerIndices);
		const ring = n >= 10 ? taubinSmooth(rawRing, cornerSet) : rawRing;
		const sides = n >= 8 ? straightSides(rawRing, Math.max(0.06, tol * 0.45)) : [];
		const curves = [], reach = 1.6;
		const withPrim = (sides, sharp) => { const prim = recognizePrimitive(outline, sides, sharp); return {curves: prim ? curvesOf(prim, ringSignedArea(outline) > 0) : curves, prim}; };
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
		const fit = (run, t1, t2) => { if (run.length >= 2) fitCubicSpan(run, t1, t2, spanTolFn ? spanTolFn(run, tol) : tol, curves); };
		if (!sides.length) {
			const starts = cornerIndices.length ? cornerIndices : [0], loop = !cornerIndices.length;
			const around = unit2(sub2(ring[2 % n], ring[(n - 2 + n) % n]));
			for (let s = 0; s < starts.length; s++) {
				const a = starts[s], b = starts[s + 1] ?? starts[0] + n;
				fit(Array.from({length: b - a + 1}, (_, i) => ring[(a + i) % n]), loop ? around : tangentAt(a, 1), loop ? [-around[0], -around[1]] : tangentAt(b % n, -1));
			}
			return withPrim(sides, 0);
		}
		const foot = (l, p) => { const t = (p[0] - l.x) * l.dx + (p[1] - l.y) * l.dy; return [l.x + t * l.dx, l.y + t * l.dy]; };
		let sharp = 0;
		const joints = sides.map((a, s) => {
			const b = sides[(s + 1) % sides.length], end = s + 1 < sides.length ? b.from : b.from + n;
			const p = rawRing[a.to % n], q = rawRing[end % n], cross = a.dx * b.dy - a.dy * b.dx;
			let gap = 0;
			for (let i = a.to; i < end; i++) gap += len2(sub2(rawRing[(i + 1) % n], rawRing[i % n]));
			if (Math.abs(cross) > 0.12 && gap <= 3) {
				const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / cross, x = [a.x + t * a.dx, a.y + t * a.dy];
				if (Math.min(len2(sub2(x, p)), len2(sub2(x, q))) <= 2.2) { sharp++; return {out: x, into: x}; }
			}
			return {out: foot(a, p), into: foot(b, q), from: a.to, to: end, a, b};
		});
		for (let s = 0; s < sides.length; s++) {
			const p = joints[(s + sides.length - 1) % sides.length].into, {out: q, into, from, to, a, b} = joints[s], third = mul2(sub2(q, p), 1 / 3);
			curves.push([p, add2(p, third), sub2(q, third), q]);
			if (!a) continue;
			const run = [q];
			for (let i = from + 1; i < to; i++) run.push(ring[i % n]);
			run.push(into);
			const cuts = [0];
			for (let i = 1; i < run.length - 1; i++) if (cornerSet.has((from + i) % n) && len2(sub2(run[i], q)) > 1 && len2(sub2(run[i], into)) > 1) cuts.push(i);
			cuts.push(run.length - 1);
			for (let c = 0; c + 1 < cuts.length; c++) {
				const part = run.slice(cuts[c], cuts[c + 1] + 1), m = part.length;
				const lead = (k, dir) => { let j = k, d = 0; while (d < reach && part[j + dir]) { d += len2(sub2(part[j + dir], part[j])); j += dir; } return unit2(sub2(part[j], part[k])); };
				let t1 = lead(0, 1), t2 = lead(m - 1, -1);
				if (!c && dot2(t1, [a.dx, a.dy]) > 0.8) t1 = [a.dx, a.dy];
				if (c + 2 === cuts.length && dot2(t2, [-b.dx, -b.dy]) > 0.8) t2 = [-b.dx, -b.dy];
				fit(part, t1, t2);
			}
		}
		return withPrim(sides, sharp);
	}

	let stairs = false;
	function recognizePrimitive(ring, sides, sharp) {
		const n = ring.length;
		if (n < 8) return null;
		let area = 0, cx = 0, cy = 0, xx = 0, xy = 0, yy = 0;
		const [ox, oy] = ring[0];
		for (let i = 0; i < n; i++) {
			const ax = ring[i][0] - ox, ay = ring[i][1] - oy, bx = ring[(i + 1) % n][0] - ox, by = ring[(i + 1) % n][1] - oy, f = ax * by - bx * ay;
			area += f / 2; cx += (ax + bx) * f / 6; cy += (ay + by) * f / 6;
			xx += (ax * ax + ax * bx + bx * bx) * f / 12; yy += (ay * ay + ay * by + by * by) * f / 12; xy += (ax * by + 2 * ax * ay + 2 * bx * by + bx * ay) * f / 24;
		}
		if (Math.abs(area) < 7) return null;
		cx /= area; cy /= area;
		xx = xx / area - cx * cx; yy = yy / area - cy * cy; xy = xy / area - cx * cy;
		cx += ox; cy += oy;
		const size = Math.abs(area), fits = (off, half) => {
			let sum = 0;
			for (const p of ring) { const d = Math.abs(off(p)); if (d > Math.min(stairs ? 0.8 : 0.4, half * 0.3)) return false; sum += d * d; }
			return Math.sqrt(sum / n) < Math.min(stairs ? 0.35 : 0.16, half * 0.1);
		};
		const turned = (rot, [x, y]) => { const c = Math.cos(rot), s = Math.sin(rot); return [(x - cx) * c + (y - cy) * s, (y - cy) * c - (x - cx) * s]; };
		const level = rot => Math.abs(rot) < 0.006 ? 0 : rot;

		const mean = (xx + yy) / 2, spread = Math.hypot((xx - yy) / 2, xy);
		let rx = 2 * Math.sqrt(mean + spread), ry = 2 * Math.sqrt(Math.max(0, mean - spread)), rot = level(0.5 * Math.atan2(2 * xy, xx - yy));
		const scale = Math.sqrt(size / (Math.PI * rx * ry));
		rx *= scale; ry *= scale;
		const round = rx - ry < Math.max(0.12, 0.004 * rx);
		if (round) { rx = ry = Math.sqrt(size / Math.PI); rot = 0; } else if (Math.abs(Math.abs(rot) - Math.PI / 2) < 0.006) { rot = 0; [rx, ry] = [ry, rx]; }
		const oval = ry >= 1.4 && fits(p => { const [x, y] = turned(rot, p), q = Math.hypot(x / rx, y / ry); return (q - 1) * q / (Math.hypot(x / (rx * rx), y / (ry * ry)) || 1); }, Math.min(rx, ry));
		if (oval && sharp < 4) return round ? {kind: 'circle', cx, cy, r: rx} : {kind: 'ellipse', cx, cy, rx, ry, rot};

		const facing = (a, b) => a.dx * b.dx + a.dy * b.dy < -0.9995, across = (a, b) => Math.abs((b.x - a.x) * a.dy - (b.y - a.y) * a.dx);
		const boxed = sides.length === 4 && facing(sides[0], sides[2]) && facing(sides[1], sides[3]) && Math.abs(dot2([sides[0].dx, sides[0].dy], [sides[1].dx, sides[1].dy])) < 0.02;
		if (boxed || (sides.length === 2 && facing(...sides))) {
			const long = !boxed || across(sides[0], sides[2]) < across(sides[1], sides[3]) ? sides[0] : sides[1];
			const turn = sides.reduce(([c, s], l) => { const a = 4 * Math.atan2(l.dy, l.dx); return [c + l.length ** 3 * Math.cos(a), s + l.length ** 3 * Math.sin(a)]; }, [0, 0]);
			rot = Math.atan2(long.dy, long.dx);
			let w0, h0, r = 0;
			rot += Math.atan2(turn[1] * Math.cos(4 * rot) - turn[0] * Math.sin(4 * rot), turn[0] * Math.cos(4 * rot) + turn[1] * Math.sin(4 * rot)) / 4;
			if (rot > Math.PI / 2 + 1e-9) rot -= Math.PI; else if (rot <= -Math.PI / 2 + 1e-9) rot += Math.PI;
			if (boxed) {
				h0 = Math.min(across(sides[0], sides[2]), across(sides[1], sides[3])); w0 = Math.max(across(sides[0], sides[2]), across(sides[1], sides[3]));
				if (sharp < 4) r = Math.min(h0 / 2, Math.sqrt(Math.max(0, w0 * h0 - size) / (4 - Math.PI)));
				const middle = (a, b) => [(a.x * a.dy - a.y * a.dx - (b.x * b.dy - b.y * b.dx)) / 2, a];
				const [o1, a] = middle(sides[0], sides[2]), [o2, b] = middle(sides[1], sides[3]), det = a.dx * b.dy - a.dy * b.dx;
				cx = (a.dx * o2 - b.dx * o1) / det; cy = (a.dy * o2 - b.dy * o1) / det;
			} else { h0 = across(...sides); r = h0 / 2; w0 = h0 + (size - Math.PI * r * r) / h0; }
			rot = level(rot);
			if (Math.abs(Math.abs(rot) - Math.PI / 2) < 0.006) { rot = 0; [w0, h0] = [h0, w0]; }
			const edge = p => {
				const [x, y] = turned(rot, p), qx = Math.abs(x) - w0 / 2 + r, qy = Math.abs(y) - h0 / 2 + r;
				return qx > 0 && qy > 0 && r ? Math.hypot(qx, qy) - r : Math.max(qx, qy) - r;
			};
			if (w0 >= 2 && h0 >= 2 && fits(edge, Math.max(w0, h0))) return {kind: 'rect', cx, cy, w: w0, h: h0, r, rot};
		}
		return null;
	}
	function curvesOf(prim, forward) {
		const {cx, cy, rot = 0} = prim, c = Math.cos(rot), s = Math.sin(rot), curves = [];
		const at = (x, y) => [cx + x * c - y * s, cy + x * s + y * c];
		const box = prim.kind === 'rect', rx = box ? prim.r : prim.rx ?? prim.r, ry = box ? prim.r : prim.ry ?? prim.r, ex = box ? prim.w / 2 - rx : 0, ey = box ? prim.h / 2 - ry : 0, k = 0.5523;
		for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
			const flat = sx === sy, u = [sx * (ex + rx), sy * ey], v = [sx * ex, sy * (ey + ry)], uk = [u[0], u[1] + sy * k * ry], vk = [v[0] + sx * k * rx, v[1]];
			if (rx) curves.push((flat ? [u, uk, vk, v] : [v, vk, uk, u]).map(p => at(...p)));
			if (box) {
				const a = flat ? v : u, b = flat ? [-a[0], a[1]] : [a[0], -a[1]], third = i => [a[0] + (b[0] - a[0]) * i / 3, a[1] + (b[1] - a[1]) * i / 3];
				if (a[0] !== b[0] || a[1] !== b[1]) curves.push([0, 1, 2, 3].map(i => at(...third(i))));
			}
		}
		return forward ? curves : curves.reverse().map(b => b.slice().reverse());
	}

	function curvesToSvgPath(subpaths, closeAll = true) {
		if (joined) return joinedPath(subpaths, closeAll);
		const path = pathWriter();
		for (const curves of subpaths) {
			if (!curves.length) continue;
			path.move(curves[0][0]);
			for (const curve of curves) path.curve(...curve);
			path.close();
		}
		return String(path);
	}

	function joinedPath(subpaths, closeAll) {
		const cutP = isPoster && opaqueCount < total;
		const qv = (v, q) => Math.round((v * GRID) / q) * q;
		const pN = (buf, n, first) => buf + (first || n < 0 ? n : ' ' + n);
		const enc = [];
		for (const curves of subpaths) {
			if (!curves.length) continue;
			const hdQ = cutP ? 5 : 1, lineOff = cutP ? 0.22 : 0.09;
			const q0 = curves[0][4] ? 5 : 1;
			const x0 = qv(curves[0][0][0], q0), y0 = qv(curves[0][0][1], q0);
			let px = x0, py = y0, body = '', cmd = '', cnt = 0, plx = 0, ply = 0, hasL = false;
			const flushL = () => {
				if (!hasL) return;
				if (plx || ply) {
					if (cmd !== 'l') { body += 'l'; cmd = 'l'; body = pN(body, plx, true); } else body = pN(body, plx, false);
					body = pN(body, ply, false); cnt++;
				}
				plx = 0; ply = 0; hasL = false;
			};
			for (const seg of curves) {
				const [a, b, c, e, hid] = seg;
				const eq = hid ? 5 : 1, hq = hid ? 10 : hdQ, lo = hid ? 0.45 : lineOff;
				const ex = qv(e[0], eq), ey = qv(e[1], eq);
				const dx = e[0] - a[0], dy = e[1] - a[1], ch = Math.hypot(dx, dy);
				if ((hid && ch <= 2.2) || (cutP && ch <= 1.05) || (ch > 1e-6 && Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / ch < lo && Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / ch < lo)) {
					const lx = ex - px, ly = ey - py;
					if (!lx && !ly) continue;
					if (hasL) {
						const tx = plx + lx, ty = ply + ly, tl = Math.hypot(tx, ty);
						if (tl > 1e-4 && Math.abs(plx * ty - ply * tx) / tl <= (hid ? 4.5 : (cutP ? 1.5 : 0.8))) { plx = tx; ply = ty; px = ex; py = ey; continue; }
						flushL();
					}
					plx = lx; ply = ly; hasL = true;
				} else {
					flushL();
					const bx = qv(b[0], hq), by = qv(b[1], hq), cx = qv(c[0], hq), cy = qv(c[1], hq);
					if (bx === px && by === py && cx === px && cy === py && ex === px && ey === py) continue;
					if (cmd !== 'c') { body += 'c'; cmd = 'c'; body = pN(body, bx - px, true); } else body = pN(body, bx - px, false);
					body = pN(body, by - py, false); body = pN(body, cx - px, false); body = pN(body, cy - py, false); body = pN(body, ex - px, false); body = pN(body, ey - py, false);
					cnt++;
				}
				px = ex; py = ey;
			}
			if (hasL) { if (closeAll && px === x0 && py === y0 && cnt > 0) hasL = false; else flushL(); }
			if (cnt) enc.push({x0, y0, ex: closeAll ? x0 : px, ey: closeAll ? y0 : py, body});
		}
		if (!enc.length) return '';
		if (cutP && closeAll && enc.length > 2) {
			for (let i = 1; i < enc.length - 1; i++) {
				const sx = enc[i - 1].ex, sy = enc[i - 1].ey;
				let best = i, bd = Math.abs(enc[i].x0 - sx) + Math.abs(enc[i].y0 - sy);
				for (let j = i + 1; j < enc.length; j++) {
					const d = Math.abs(enc[j].x0 - sx) + Math.abs(enc[j].y0 - sy);
					if (d < bd) { bd = d; best = j; }
				}
				if (best !== i) { const tmp = enc[i]; enc[i] = enc[best]; enc[best] = tmp; }
			}
		}
		let out = '', sx = 0, sy = 0;
		const pair = (ch, a, b) => pN(pN(ch, a, true), b, false);
		for (let i = 0; i < enc.length; i++) {
			const sp = enc[i];
			out += (i ? pair('m', sp.x0 - sx, sp.y0 - sy) : pair('M', sp.x0, sp.y0)) + sp.body + (closeAll ? 'z' : '');
			sx = sp.ex; sy = sp.ey;
		}
		return out;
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
	let gradSerial = 0, gradSum = w * 31 + h;
	for (let i = 0, step = Math.max(1, Math.floor(workRgba.length / 65536) | 1); i < workRgba.length; i += step) gradSum = Math.imul(gradSum ^ workRgba[i], 16777619);
	const gradName = 'g' + (gradSum >>> 0).toString(36) + '-';

	function emitShapeRecord(prim, subpaths, fillHex, gradientDef, bbox, opacity = 1, hasHole = true) {
		const opAttr = opacity < 0.995 ? ` fill-opacity="${Math.round(opacity * 1000) / 1000}"` : '';
		let fillAttr = `fill="${fillHex}"`;
		if (gradientDef) {
			const gid = gradientDef.id || gradName + ++gradSerial;
			if (!gradientDef.id) defs.push(gradientDef(gid));
			if (gradientDef === pageLight) pageLight.id = gid;
			fillAttr = `fill="url(#${gid})"`;
		}
		if (prim) {
			const {kind, cx, cy, rot = 0} = prim, turn = rot ? ` transform="rotate(${Math.round(rot * 18000 / Math.PI) / 100} ${fmt(cx)} ${fmt(cy)})"` : '';
			const drawn = kind === 'rect' ? `x="${fmt(cx - prim.w / 2)}" y="${fmt(cy - prim.h / 2)}" width="${fmt(prim.w)}" height="${fmt(prim.h)}"${prim.r ? ` rx="${fmt(prim.r)}"` : ''}`
				: `cx="${fmt(cx)}" cy="${fmt(cy)}" ${kind === 'circle' ? `r="${fmt(prim.r)}"` : `rx="${fmt(prim.rx)}" ry="${fmt(prim.ry)}"`}`;
			svgElements.push(`<${kind} ${drawn} ${fillAttr}${opAttr}${turn}/>`);
			if (includeShapes) {
				const both = (sxOut + syOut) / 2, geom = {cx: cx * sxOut, cy: cy * syOut};
				if (kind === 'rect') Object.assign(geom, {w: Math.max(1, prim.w * sxOut), h: Math.max(1, prim.h * syOut), rot});
				else if (kind === 'circle') geom.r = Math.max(0.5, prim.r * both);
				else Object.assign(geom, {rx: Math.max(0.5, prim.rx * sxOut), ry: Math.max(0.5, prim.ry * syOut), rot});
				drawShapes.push({recognized: kind, style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}), ...(prim.r && kind === 'rect' && {corner: Math.min(0.5, prim.r / Math.min(prim.w, prim.h))}), geom});
			}
			return;
		}
		const svgD = curvesToSvgPath(subpaths);
		if (!svgD) return;
		svgElements.push(`<path d="${svgD}" ${fillAttr}${opAttr}${joined && (!isPoster || subpaths.length > 1 && hasHole) ? ' fill-rule="evenodd"' : ''}/>`);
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
		const path = pathWriter();
		path.move(curves[0][0]);
		for (const curve of curves) path.curve(...curve);
		if (closed) path.close();
		return String(path);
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
	function thinZhangSuen(skel, maxIter = 32) {
		const act = new Int32Array(total), toClear = new Int32Array(total);
		let nAct = 0;
		for (let y = 1; y < h - 1; y++) { const r = y * w; for (let x = 1; x < w - 1; x++) if (skel[r + x]) act[nAct++] = r + x; }
		for (let iter = 0; iter < maxIter && nAct; iter++) {
			let changed = 0;
			for (let pass = 0; pass < 2; pass++) {
				let nClear = 0, keep = 0;
				for (let i = 0; i < nAct; i++) {
					const p = act[i];
					const p2 = skel[p - w], p3 = skel[p - w + 1], p4 = skel[p + 1], p5 = skel[p + w + 1];
					const p6 = skel[p + w], p7 = skel[p + w - 1], p8 = skel[p - 1], p9 = skel[p - w - 1];
					const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
					if (B >= 2 && B <= 6 && ((!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2) === 1) && !(pass === 0 ? ((p2 * p4 * p6) || (p4 * p6 * p8)) : ((p2 * p4 * p8) || (p2 * p6 * p8)))) toClear[nClear++] = p;
					else act[keep++] = p;
				}
				for (let i = 0; i < nClear; i++) skel[toClear[i]] = 0;
				nAct = keep; changed += nClear;
			}
			if (!changed) break;
		}
	}
	if (mode === 'line-art') return (() => {
		const strokeOverride = typeof rawOptions.color === 'string' && /^#[0-9a-f]{6}$/i.test(rawOptions.color.trim()) ? rawOptions.color.trim().toLowerCase() : null;
		const laPath = (subpaths, closeAll) => curvesToSvgPath(subpaths, closeAll);
		const wL = new Float32Array(total), wA = new Float32Array(total), wB = new Float32Array(total), alphaArr = new Float32Array(total);
		for (let p = 0; p < total; p++) {
			const o = p * 4, a = workRgba[o + 3] / 255;
			alphaArr[p] = a;
			if (a === 1) { wL[p] = labL[p]; wA[p] = labA[p]; wB[p] = labB[p]; continue; }
			const r = srgbToLin[workRgba[o]] * a + (1 - a), g = srgbToLin[workRgba[o + 1]] * a + (1 - a), b = srgbToLin[workRgba[o + 2]] * a + (1 - a);
			const l = cbrtFn(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
			const m = cbrtFn(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
			const sv = cbrtFn(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
			wL[p] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * sv;
			wA[p] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * sv;
			wB[p] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * sv;
		}
		const hasCutout = opaqueCount < total * 0.94;
		const sL = new Float32Array(wL), sA = new Float32Array(wA), sB = new Float32Array(wB);
		if (flatGraphicRatio < 0.85) {
			for (let y = 1; y < h - 1; y++) {
				const row = y * w;
				for (let x = 1; x < w - 1; x++) {
					const p = row + x, cL = wL[p];
					let sumL = cL * 4, sumA = wA[p] * 4, sumB = wB[p] * 4, ws = 4;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const q = p + dy * w + dx, dL = wL[q] - cL;
						if (dL * dL > 0.008) continue;
						const wt = (!dx || !dy) ? 2 : 1;
						sumL += wL[q] * wt; sumA += wA[q] * wt; sumB += wB[q] * wt; ws += wt;
					}
					sL[p] = sumL / ws; sA[p] = sumA / ws; sB[p] = sumB / ws;
				}
			}
		}
		const maxHalfW = Math.max(5, Math.min(9, Math.round(Math.min(w, h) / 48))), diagMax = Math.max(4, Math.ceil(maxHalfW * 0.72));
		const valley = new Float32Array(total), surArr = new Float32Array(total), valleyW = new Float32Array(total), vSamples = [];
		const AXES = [[1, 0, maxHalfW, 3, 1, 1], [0, 1, maxHalfW, 3, 1, w], [1, 1, diagMax, 2, Math.SQRT2, w + 1], [1, -1, diagMax, 2, Math.SQRT2, -w + 1]];
		const sampL = (px, py) => (px < 0 || px >= w || py < 0 || py >= h) ? (hasCutout ? 1 : sL[Math.max(0, Math.min(h - 1, py)) * w + Math.max(0, Math.min(w - 1, px))]) : sL[py * w + px];
		for (let y = 0; y < h; y++) {
			const row = y * w, yIn = y >= maxHalfW && y < h - maxHalfW;
			for (let x = 0; x < w; x++) {
				const p = row + x, c = sL[p];
				if (alphaArr[p] < 0.18 || c > 0.93) continue;
				let bestV = 0, bestSur = c;
				const inside = yIn && x >= maxHalfW && x < w - maxHalfW;
				for (let a = 0; a < 4; a++) {
					const ax = AXES[a], R = ax[2], R3 = ax[3], st = ax[5];
					let hiP = c, hiN = c, hiP3 = c, hiN3 = c;
					if (inside) {
						for (let k = 1; k <= R; k++) {
							const vp = sL[p + st * k], vn = sL[p - st * k];
							if (vp > hiP) hiP = vp; if (k <= R3 && vp > hiP3) hiP3 = vp;
							if (vn > hiN) hiN = vn; if (k <= R3 && vn > hiN3) hiN3 = vn;
						}
					} else {
						const dx = ax[0], dy = ax[1];
						for (let k = 1; k <= R; k++) {
							const vp = sampL(x + dx * k, y + dy * k), vn = sampL(x - dx * k, y - dy * k);
							if (vp > hiP) hiP = vp; if (k <= R3 && vp > hiP3) hiP3 = vp;
							if (vn > hiN) hiN = vn; if (k <= R3 && vn > hiN3) hiN3 = vn;
						}
					}
					const sur = hiP < hiN ? hiP : hiN, v = Math.max((hiP3 < hiN3 ? hiP3 : hiN3) - c, sur - c - 0.032);
					if (v > bestV) { bestV = v; bestSur = sur; }
				}
				if (bestV > 0.02) { valley[p] = bestV; surArr[p] = bestSur; if (((x + y) & 1) === 0) vSamples.push(bestV); }
			}
		}
		vSamples.sort((a, b) => a - b);
		const p80V = vSamples[Math.floor(vSamples.length * 0.80)] || 0.10;
		const hiV = Math.max(0.072, Math.min(0.18, p80V * lerp(1.24, 0.78, detailLevel))), loV = hiV * 0.44;
		const inkMask = new Uint8Array(total), bfs = new Int32Array(total);
		let sp = 0;
		for (let p = 0; p < total; p++) if (valley[p] >= hiV && wL[p] <= 0.84) { inkMask[p] = 1; bfs[sp++] = p; }
		while (sp > 0) {
			const p = bfs[--sp], x = p % w, y = (p - x) / w;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx, ny = y + dy;
				if ((dx || dy) && nx >= 0 && nx < w && ny >= 0 && ny < h) {
					const q = ny * w + nx;
					if (!inkMask[q] && valley[q] >= loV && wL[q] <= 0.88) { inkMask[q] = 1; bfs[sp++] = q; }
				}
			}
		}
		const closedInk = new Uint8Array(inkMask);
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (!closedInk[p] && valley[p] >= loV * 0.48 && ((inkMask[p - 1] && inkMask[p + 1]) || (inkMask[p - w] && inkMask[p + w]) || (inkMask[p - w - 1] && inkMask[p + w + 1]) || (inkMask[p - w + 1] && inkMask[p + w - 1]))) closedInk[p] = 1;
		}
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const p = y * w + x;
			if (!closedInk[p]) continue;
			const bestSur = surArr[p] || Math.min(1, wL[p] + hiV);
			let cMin = wL[p];
			for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) {
				const xx = x + kx, yy = y + ky;
				if (xx >= 0 && xx < w && yy >= 0 && yy < h && wL[yy * w + xx] < cMin) cMin = wL[yy * w + xx];
			}
			const denom = Math.max(0.06, bestSur - cMin);
			let minSpan = Infinity;
			for (let a = 0; a < 4; a++) {
				const ax = AXES[a], dx = ax[0], dy = ax[1], R = ax[2], unit = ax[4];
				let mass = Math.max(0, Math.min(1, (bestSur - wL[p]) / denom));
				for (let sgn = 1; sgn >= -1; sgn -= 2) for (let k = 1; k <= R; k++) {
					const px = x + dx * k * sgn, py = y + dy * k * sgn;
					if (px < 0 || px >= w || py < 0 || py >= h) break;
					const f = (bestSur - wL[py * w + px]) / denom;
					if (f <= 0.24) break;
					mass += Math.min(1, f);
				}
				if (mass * unit < minSpan) minSpan = mass * unit;
			}
			valleyW[p] = Math.max(0.8, Math.min(maxHalfW * 1.6, minSpan));
		}
		{
			const bdt = new Int32Array(total), seenB = new Uint8Array(total);
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				const p = y * w + x; if (!closedInk[p]) continue;
				bdt[p] = (x === 0 || y === 0 || x === w - 1 || y === h - 1) ? 3 : Math.min(bdt[p - 1] + 3, bdt[p - w] + 3, bdt[p - w - 1] + 4, bdt[p - w + 1] + 4);
			}
			for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
				const p = y * w + x; if (!bdt[p] || x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
				bdt[p] = Math.min(bdt[p], bdt[p + 1] + 3, bdt[p + w] + 3, bdt[p + w + 1] + 4, bdt[p + w - 1] + 4);
			}
			for (let s0 = 0; s0 < total; s0++) {
				if (!closedInk[s0] || seenB[s0]) continue;
				let bsp = 0, peak = 0; const comp = [];
				seenB[s0] = 1; bfs[bsp++] = s0;
				while (bsp > 0) {
					const p = bfs[--bsp], x = p % w, y = (p - x) / w;
					comp.push(p); if (bdt[p] > peak) peak = bdt[p];
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const nx = x + dx, ny = y + dy;
						if ((dx || dy) && nx >= 0 && nx < w && ny >= 0 && ny < h && closedInk[ny * w + nx] && !seenB[ny * w + nx]) { seenB[ny * w + nx] = 1; bfs[bsp++] = ny * w + nx; }
					}
				}
				if (peak >= 16) for (const p of comp) { if (bdt[p] >= 9) closedInk[p] = 0; else if (bdt[p] >= 6) valleyW[p] = Math.min(valleyW[p], 2.0); }
			}
		}
		const coreL = [];
		for (let p = 0; p < total; p++) if (closedInk[p] && valley[p] >= hiV && alphaArr[p] >= 0.85) coreL.push(wL[p]);
		coreL.sort((a, b) => a - b);
		const cutL = (coreL.length ? coreL[Math.floor(coreL.length * 0.60)] : 0.45) + 0.01;
		let darkR = 0, darkG = 0, darkB = 0, darkCnt = 0, chSum = 0;
		for (let p = 0; p < total; p++) if (closedInk[p] && valley[p] >= hiV && alphaArr[p] >= 0.85 && wL[p] <= cutL) {
			darkR += linR[p]; darkG += linG[p]; darkB += linB[p]; darkCnt++; chSum += Math.hypot(wA[p], wB[p]);
		}
		const isCleanMono = !hasCutout && p98AbsChroma < 0.022 && darkCnt > 16;
		const detectedInkHex = strokeOverride || (darkCnt > 16 && (chSum / darkCnt) < 0.045 ? rgbToHex(linToSrgbByte(darkR / darkCnt), linToSrgbByte(darkG / darkCnt), linToSrgbByte(darkB / darkCnt)) : '#181818');
		report(0.32);
		const nearInk = new Uint8Array(total), nearInk1 = new Uint8Array(total);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (closedInk[y * w + x]) {
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
				const nx = x + dx, ny = y + dy;
				if (nx >= 0 && nx < w && ny >= 0 && ny < h) { nearInk[ny * w + nx] = 1; if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) nearInk1[ny * w + nx] = 1; }
			}
		}
		const gradMag = new Float32Array(total), gradCos = new Float32Array(total), gradSin = new Float32Array(total), isAlphaBorder = new Uint8Array(total), gradSamples = [];
		const sobX = (a, p) => (a[p - w + 1] + 2 * a[p + 1] + a[p + w + 1]) - (a[p - w - 1] + 2 * a[p - 1] + a[p + w - 1]);
		const sobY = (a, p) => (a[p + w - 1] + 2 * a[p + w] + a[p + w + 1]) - (a[p - w - 1] + 2 * a[p - w] + a[p - w + 1]);
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (hasCutout && alphaArr[p] >= 0.35 && (alphaArr[p - 1] < 0.35 || alphaArr[p + 1] < 0.35 || alphaArr[p - w] < 0.35 || alphaArr[p + w] < 0.35)) {
				isAlphaBorder[p] = 1; gradMag[p] = 0.65;
				const ax = (alphaArr[p + 1] >= 0.35) - (alphaArr[p - 1] >= 0.35), ay = (alphaArr[p + w] >= 0.35) - (alphaArr[p - w] >= 0.35), al = Math.hypot(ax, ay) || 1;
				gradCos[p] = ax / al; gradSin[p] = ay / al; continue;
			}
			if (alphaArr[p] < 0.35) continue;
			const gxL = sobX(sL, p), gyL = sobY(sL, p), gxA = sobX(sA, p), gyA = sobY(sA, p), gxB = sobX(sB, p), gyB = sobY(sB, p);
			const mL2 = gxL * gxL + gyL * gyL, mA2 = gxA * gxA + gyA * gyA, mB2 = gxB * gxB + gyB * gyB;
			const mag = Math.sqrt(mL2 + 1.6 * (mA2 + mB2)) * 0.25;
			gradMag[p] = mag;
			const dx = mL2 >= mA2 && mL2 >= mB2 ? gxL : mA2 >= mB2 ? gxA : gxB, dy = mL2 >= mA2 && mL2 >= mB2 ? gyL : mA2 >= mB2 ? gyA : gyB, dl = Math.hypot(dx, dy) || 1;
			gradCos[p] = dx / dl; gradSin[p] = dy / dl;
			if (((x + y) & 3) === 0 && mag > 0.02) gradSamples.push(mag);
		}
		gradSamples.sort((a, b) => a - b);
		const p88Grad = gradSamples[Math.floor(gradSamples.length * 0.88)] || 0.10, hasStrongInk = darkCnt > total * 0.008;
		const hiEdge = Math.max(hasStrongInk ? 0.115 : 0.042, Math.min(0.24, p88Grad * lerp(1.45, hasStrongInk ? 1.15 : 0.74, detailLevel))), loEdge = hiEdge * 0.50;
		const nms = new Float32Array(total);
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (isAlphaBorder[p]) { if (!nearInk1[p]) nms[p] = Math.max(0.65, hiEdge); continue; }
			if (nearInk[p] || gradMag[p] < loEdge) continue;
			const cx = Math.round(gradCos[p]), sy = Math.round(gradSin[p]), m = gradMag[p];
			if (m >= gradMag[(y + sy) * w + (x + cx)] && m > gradMag[(y - sy) * w + (x - cx)]) nms[p] = m;
		}
		const edgeMask = new Uint8Array(total);
		sp = 0;
		for (let p = 0; p < total; p++) if (nms[p] >= hiEdge) { edgeMask[p] = 1; bfs[sp++] = p; }
		while (sp > 0) {
			const p = bfs[--sp], x = p % w, y = (p - x) / w;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx, ny = y + dy;
				if ((dx || dy) && nx > 0 && nx < w - 1 && ny > 0 && ny < h - 1 && !edgeMask[ny * w + nx] && nms[ny * w + nx] >= loEdge) { edgeMask[ny * w + nx] = 1; bfs[sp++] = ny * w + nx; }
			}
		}
		const skel = new Uint8Array(total);
		for (let p = 0; p < total; p++) if (closedInk[p] || edgeMask[p]) skel[p] = 1;
		for (let x = 0; x < w; x++) { if (skel[x]) { skel[w + x] = 1; skel[x] = 0; } if (skel[(h - 1) * w + x]) { skel[(h - 2) * w + x] = 1; skel[(h - 1) * w + x] = 0; } }
		for (let y = 0; y < h; y++) { if (skel[y * w]) { skel[y * w + 1] = 1; skel[y * w] = 0; } if (skel[y * w + w - 1]) { skel[y * w + w - 2] = 1; skel[y * w + w - 1] = 0; } }
		thinZhangSuen(skel, 32);
		const NBR8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (!skel[p]) continue;
			const n = skel[p - w], e = skel[p + 1], s = skel[p + w], wst = skel[p - 1];
			if (!((n && e) || (e && s) || (s && wst) || (wst && n))) continue;
			const ring = [];
			for (let k = 0; k < 8; k++) if (skel[p + NBR8[k][1] * w + NBR8[k][0]]) ring.push(k);
			if (ring.length < 2) continue;
			const seen = new Uint8Array(ring.length), q = [0]; seen[0] = 1; let cnt = 1;
			while (q.length) {
				const u = q.pop();
				for (let v = 0; v < ring.length; v++) {
					const d = Math.min(Math.abs(ring[u] - ring[v]), 8 - Math.abs(ring[u] - ring[v]));
					if (!seen[v] && (d === 1 || (d === 2 && !(ring[u] & 1) && !(ring[v] & 1)))) { seen[v] = 1; cnt++; q.push(v); }
				}
			}
			if (cnt === ring.length) skel[p] = 0;
		}
		const deg8 = p => { let d = 0; for (const [dx, dy] of NBR8) if (skel[p + dy * w + dx]) d++; return d; };
		const spurMax = Math.round(lerp(isCleanMono ? 6 : 9, isCleanMono ? 2 : 5, detailLevel));
		for (let pass = 0; pass < 2; pass++) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const start = y * w + x;
			if (!skel[start] || deg8(start) !== 1) continue;
			const path = [start]; let prev = -1, cur = start, hitJ = false;
			while (path.length <= spurMax) {
				let nxt = -1, d = 0;
				for (const [dx, dy] of NBR8) { const q = cur + dy * w + dx; if (skel[q]) { d++; if (q !== prev) nxt = q; } }
				if (d >= 3) { hitJ = true; break; }
				if (nxt < 0 || d !== 2) break;
				path.push(nxt); prev = cur; cur = nxt;
			}
			if (hitJ && path.length <= spurMax) for (const q of path) skel[q] = 0;
		}
		report(0.64);
		const localWidth = new Float32Array(total), degree = new Uint8Array(total), juncCluster = new Int32Array(total).fill(-1);
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (skel[p]) { degree[p] = deg8(p); localWidth[p] = closedInk[p] ? Math.max(0.8, Math.min(maxHalfW * 2, valleyW[p] || 1.3)) : 1.25; }
		}
		for (let p = 0; p < total; p++) if (skel[p] && degree[p] >= 3 && juncCluster[p] < 0) {
			let jsp = 0; juncCluster[p] = p; bfs[jsp++] = p;
			while (jsp > 0) { const u = bfs[--jsp]; for (const [dx, dy] of NBR8) { const v = u + dy * w + dx; if (skel[v] && degree[v] >= 3 && juncCluster[v] < 0) { juncCluster[v] = p; bfs[jsp++] = v; } } }
		}
		const jKey = node => { let r = juncCluster[node]; if (r < 0) return -1; while (juncCluster[r] >= 0 && juncCluster[r] !== r) r = juncCluster[r] = juncCluster[juncCluster[r]]; return r; };
		const visitedEdge = new Set(), edgeId = (a, b) => a < b ? a * total + b : b * total + a, active = [];
		const pushChain = (px, closed) => active.push({id: active.length, px, closed, dead: false});
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const start = y * w + x;
			if (!skel[start] || degree[start] === 2) continue;
			if (!degree[start]) { if (closedInk[start] && valley[start] >= hiV * 1.45) pushChain([start], false); continue; }
			for (const [dx, dy] of NBR8) {
				const nxt = start + dy * w + dx, eid = edgeId(start, nxt);
				if (!skel[nxt] || visitedEdge.has(eid)) continue;
				visitedEdge.add(eid);
				if (jKey(start) >= 0 && jKey(start) === jKey(nxt)) continue;
				const chain = [start, nxt]; let prev = start, cur = nxt;
				while (degree[cur] === 2) {
					let step = -1;
					for (const [qx, qy] of NBR8) { const q = cur + qy * w + qx; if (skel[q] && q !== prev && !visitedEdge.has(edgeId(cur, q))) { step = q; break; } }
					if (step < 0) break;
					visitedEdge.add(edgeId(cur, step)); chain.push(step); prev = cur; cur = step;
				}
				if (!isCleanMono && chain.length <= 3 && jKey(chain[0]) >= 0 && jKey(cur) >= 0) {
					const aC = jKey(chain[0]), bC = jKey(cur);
					if (aC !== bC) juncCluster[bC] = aC;
					continue;
				}
				pushChain(chain, chain.length >= 4 && chain[0] === chain[chain.length - 1]);
			}
		}
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const start = y * w + x;
			if (!skel[start] || degree[start] !== 2) continue;
			let first = -1;
			for (const [dx, dy] of NBR8) { const q = start + dy * w + dx; if (skel[q] && !visitedEdge.has(edgeId(start, q))) { first = q; break; } }
			if (first < 0) continue;
			visitedEdge.add(edgeId(start, first));
			const chain = [start, first]; let prev = start, cur = first;
			while (cur !== start) {
				let step = -1;
				for (const [qx, qy] of NBR8) { const q = cur + qy * w + qx; if (skel[q] && q !== prev && !visitedEdge.has(edgeId(cur, q))) { step = q; break; } }
				if (step < 0) break;
				visitedEdge.add(edgeId(cur, step)); chain.push(step); prev = cur; cur = step;
			}
			pushChain(chain, Math.hypot((cur % w) - (start % w), ((cur / w) | 0) - ((start / w) | 0)) <= 1.5);
		}
		const nodeMap = new Map();
		const addEnd = (node, cid) => { const jk = jKey(node); if (jk >= 0) { if (!nodeMap.has(jk)) nodeMap.set(jk, new Set()); nodeMap.get(jk).add(cid); } };
		for (const c of active) if (!c.closed && c.px.length >= 2) { addEnd(c.px[0], c.id); addEnd(c.px[c.px.length - 1], c.id); }
		const intoVec = (px, atS) => {
			const i0 = px.length >= 5 ? 1 : 0, i1 = Math.min(px.length - 1, 7);
			const p0 = atS ? px[i0] : px[px.length - 1 - i0], p1 = atS ? px[i1] : px[px.length - 1 - i1];
			return unit2([(p1 % w) - (p0 % w), ((p1 / w) | 0) - ((p0 / w) | 0)]);
		};
		for (const [jk, set] of nodeMap) {
			while (set.size >= 2) {
				const ids = [...set].filter(id => !active[id].dead && !active[id].closed);
				let bestPair = null, bestDot = -0.35;
				for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
					const ca = active[ids[i]], cb = active[ids[j]];
					const aS = jKey(ca.px[0]) === jk, aE = jKey(ca.px[ca.px.length - 1]) === jk;
					const bS = jKey(cb.px[0]) === jk, bE = jKey(cb.px[cb.px.length - 1]) === jk;
					if ((!aS && !aE) || (!bS && !bE)) continue;
					const wa = localWidth[ca.px[aS ? Math.min(2, ca.px.length - 1) : Math.max(0, ca.px.length - 3)]] || 1.5;
					const wb = localWidth[cb.px[bS ? Math.min(2, cb.px.length - 1) : Math.max(0, cb.px.length - 3)]] || 1.5;
					if (Math.max(wa, wb) / Math.max(0.5, Math.min(wa, wb)) > 2.4) continue;
					const d = dot2(intoVec(ca.px, aS), intoVec(cb.px, bS));
					if (d < bestDot) { bestDot = d; bestPair = [ca, cb, aS, bS]; }
				}
				if (!bestPair) break;
				const [ca, cb, aS, bS] = bestPair, pA = aS ? ca.px.slice().reverse() : ca.px, pB = bS ? cb.px : cb.px.slice().reverse();
				const merged = pA[pA.length - 1] === pB[0] ? pA.concat(pB.slice(1)) : pA.concat(pB);
				ca.px = merged; ca.closed = merged.length >= 6 && (merged[0] === merged[merged.length - 1] || (jKey(merged[0]) >= 0 && jKey(merged[0]) === jKey(merged[merged.length - 1])));
				cb.dead = true; set.delete(ca.id); set.delete(cb.id);
				if (!ca.closed) { addEnd(ca.px[0], ca.id); addEnd(ca.px[ca.px.length - 1], ca.id); }
			}
		}
		const gapMax = Math.max(7, Math.min(12, Math.round(Math.min(w, h) / 32)));
		const outVec = (px, atS) => {
			const k = Math.min(px.length - 1, 6), pE = atS ? px[0] : px[px.length - 1], pI = atS ? px[k] : px[px.length - 1 - k];
			return unit2([(pE % w) - (pI % w), ((pE / w) | 0) - ((pI / w) | 0)]);
		};
		for (let round = 0; round < 3; round++) {
			const ends = [], cellSz = gapMax + 1, gw = Math.ceil(w / cellSz) + 1, buckets = new Map(), cands = [];
			for (const c of active) if (!c.dead && !c.closed && c.px.length >= 3) {
				ends.push({cid: c.id, atS: true, p: c.px[0], t: outVec(c.px, true)}, {cid: c.id, atS: false, p: c.px[c.px.length - 1], t: outVec(c.px, false)});
			}
			for (let i = 0; i < ends.length; i++) {
				const bk = (((ends[i].p / w) | 0) / cellSz | 0) * gw + (((ends[i].p % w) / cellSz) | 0);
				if (!buckets.has(bk)) buckets.set(bk, []);
				buckets.get(bk).push(i);
			}
			for (let i = 0; i < ends.length; i++) {
				const ea = ends[i], ax = ea.p % w, ay = (ea.p / w) | 0, cx = (ax / cellSz) | 0, cy = (ay / cellSz) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const list = buckets.get((cy + dy) * gw + (cx + dx));
					if (!list) continue;
					for (const j of list) if (j > i) {
						const eb = ends[j], bx = eb.p % w, by = (eb.p / w) | 0, dist = Math.hypot(bx - ax, by - ay);
						if ((ea.cid === eb.cid && active[ea.cid].px.length < 10) || dist < 0.9 || dist > gapMax) continue;
						const u = [(bx - ax) / dist, (by - ay) / dist], da = dot2(ea.t, u), db = dot2(eb.t, [-u[0], -u[1]]);
						const minA = isCleanMono ? 0.62 : (dist <= 2.8 ? 0.30 : 0.52);
						if (da < minA || db < minA || dot2(ea.t, eb.t) > (isCleanMono ? -0.5 : -0.18)) continue;
						const steps = Math.max(1, Math.round(dist));
						let minV = Infinity, sumV = 0, cnt = 0;
						for (let s = 1; s < steps; s++) { const v = valley[Math.round(ay + (by - ay) * s / steps) * w + Math.round(ax + (bx - ax) * s / steps)]; if (v < minV) minV = v; sumV += v; cnt++; }
						if (!(isAlphaBorder[ea.p] && isAlphaBorder[eb.p]) && cnt > 0) {
							const avgV = sumV / cnt;
							if (isCleanMono ? (dist > 2.1 || avgV < loV * 0.55) : (dist > 3.8 ? (minV < loV * 0.12 || avgV < loV * 0.24) : (avgV < loV * 0.06))) continue;
						}
						cands.push({score: dist / (0.15 + Math.max(0.05, da) * Math.max(0.05, db)), ea, eb, dist, ax, ay, bx, by});
					}
				}
			}
			if (!cands.length) break;
			cands.sort((a, b) => a.score - b.score);
			const used = new Set(); let mergedAny = false;
			for (const {ea, eb, ax, ay, bx, by, dist} of cands) {
				const kA = ea.cid * 2 + (ea.atS ? 0 : 1), kB = eb.cid * 2 + (eb.atS ? 0 : 1), ca = active[ea.cid], cb = active[eb.cid];
				if (used.has(kA) || used.has(kB) || ca.dead || cb.dead || ca.closed || cb.closed) continue;
				const bridge = [], steps = Math.max(1, Math.round(dist)), wA0 = localWidth[ea.p] || 1.3, wB0 = localWidth[eb.p] || 1.3;
				for (let s = 1; s < steps; s++) {
					const t = s / steps, mp = Math.round(ay + (by - ay) * t) * w + Math.round(ax + (bx - ax) * t);
					if (!localWidth[mp]) localWidth[mp] = wA0 * (1 - t) + wB0 * t;
					bridge.push(mp);
				}
				if (ca.id === cb.id) { ca.px = ca.px.concat(bridge, [ca.px[0]]); ca.closed = true; used.add(kA); used.add(kB); mergedAny = true; continue; }
				ca.px = (ea.atS ? ca.px.slice().reverse() : ca.px).concat(bridge, eb.atS ? cb.px : cb.px.slice().reverse());
				cb.dead = true; used.add(kA); used.add(kB); used.add(cb.id * 2); used.add(cb.id * 2 + 1); mergedAny = true;
			}
			if (!mergedAny) break;
		}
		report(0.84);
		const buildEnvelope = (pts, widths, closed, tol) => {
			const n = pts.length;
			if (n === 1) {
				const r = Math.max(0.45, widths[0] * 0.5), [cx, cy] = pts[0], k = r * 0.552;
				return [[[[cx + r, cy], [cx + r, cy + k], [cx + k, cy + r], [cx, cy + r]], [[cx, cy + r], [cx - k, cy + r], [cx - r, cy + k], [cx - r, cy]], [[cx - r, cy], [cx - r, cy - k], [cx - k, cy - r], [cx, cy - r]], [[cx, cy - r], [cx + k, cy - r], [cx + r, cy - k], [cx + r, cy]]]];
			}
			const sm = closed && n >= 6 ? taubinSmooth(pts[0][0] === pts[n - 1][0] && pts[0][1] === pts[n - 1][1] ? pts.slice(0, -1) : pts, new Set()) : pts;
			const m = sm.length, rad = new Float32Array(m), left = new Array(m), right = new Array(m), tang = new Array(m);
			for (let i = 0; i < m; i++) rad[i] = Math.max(0.32, (widths[Math.min(widths.length - 1, i)] || 1.1) * 0.5);
			for (let pass = 0; pass < 2; pass++) { const pr = new Float32Array(rad); for (let i = 1; i < m - 1; i++) rad[i] = 0.25 * pr[i - 1] + 0.5 * pr[i] + 0.25 * pr[i + 1]; }
			for (let i = 0; i < m; i++) {
				const t = unit2(sub2(closed ? sm[(i + 1) % m] : sm[Math.min(m - 1, i + 1)], closed ? sm[(i + m - 1) % m] : sm[Math.max(0, i - 1)]));
				tang[i] = t; left[i] = [sm[i][0] - t[1] * rad[i], sm[i][1] + t[0] * rad[i]]; right[i] = [sm[i][0] + t[1] * rad[i], sm[i][1] - t[0] * rad[i]];
			}
			if (closed && m >= 4) {
				const cO = fitRingCurves(left, tol).curves, cI = fitRingCurves(right.slice().reverse(), tol).curves;
				return cO.length && cI.length ? [cO, cI] : [];
			}
			const cL = fitOpenChainCurves(left, tol), cR = fitOpenChainCurves(right.slice().reverse(), tol);
			if (!cL.length || !cR.length) return [];
			const tE = tang[m - 1], rE = rad[m - 1] * 1.333, lE = cL[cL.length - 1][3], rS = cR[0][0];
			const t0 = tang[0], r0 = rad[0] * 1.333, rL = cR[cR.length - 1][3], l0 = cL[0][0];
			return [cL.concat([[lE, [lE[0] + tE[0] * rE, lE[1] + tE[1] * rE], [rS[0] + tE[0] * rE, rS[1] + tE[1] * rE], rS]], cR, [[rL, [rL[0] - t0[0] * r0, rL[1] - t0[1] * r0], [l0[0] - t0[0] * r0, l0[1] - t0[1] * r0], l0]])];
		};
		const minPixels = Math.max(4, Math.round(lerp(11, 5, detailLevel))), strokeTol = lerp(0.95, 0.34, detailLevel);
		for (const c of active) {
			if (c.dead) continue;
			const n = c.px.length;
			if (!c.closed && n < minPixels) {
				const touchesJ = jKey(c.px[0]) >= 0 || jKey(c.px[n - 1]) >= 0;
				let peakV = 0; for (const p of c.px) if (valley[p] > peakV) peakV = valley[p];
				if (isCleanMono ? (n < 2 && peakV < hiV * 1.15) : (touchesJ ? (n < 4 || peakV < hiV * 1.55) : (n < 2 || peakV < hiV * 1.32))) continue;
			}
			const pts = new Array(n), widths = new Float32Array(n);
			let minW = Infinity, maxW = 0, sumW = 0, inkPx = 0;
			for (let i = 0; i < n; i++) {
				const p = c.px[i], px0 = p % w, py0 = (p - px0) / w;
				if (closedInk[p]) inkPx++;
				let wx = 0, wy = 0, wtSum = 0;
				if (closedInk[p] && px0 > 0 && px0 < w - 1 && py0 > 0 && py0 < h - 1) {
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const wt = valley[p + dy * w + dx]; if (wt > 0) { wx += dx * wt; wy += dy * wt; wtSum += wt; } }
				}
				pts[i] = [px0 + 0.5 + (wtSum > 1e-4 ? Math.max(-0.35, Math.min(0.35, wx / wtSum)) : 0), py0 + 0.5 + (wtSum > 1e-4 ? Math.max(-0.35, Math.min(0.35, wy / wtSum)) : 0)];
				widths[i] = localWidth[p] || 1.25;
			}
			if (n >= 4 && !c.closed) {
				if (jKey(c.px[0]) >= 0) widths[0] = widths[1] = Math.min(widths[0], widths[Math.min(n - 1, 2)]);
				if (jKey(c.px[n - 1]) >= 0) widths[n - 1] = widths[n - 2] = Math.min(widths[n - 1], widths[Math.max(0, n - 3)]);
			}
			for (let i = 0; i < n; i++) { const lw = widths[i]; sumW += lw; if (lw < minW) minW = lw; if (lw > maxW) maxW = lw; }
			const meanW = Math.max(0.65, Math.min(32, Math.round((sumW / n) * 20) / 20));
			if ((maxW - minW < Math.max(0.32, 0.14 * meanW) || !inkPx) && n >= 2) {
				const curves = c.closed && n >= 6 ? fitRingCurves(pts[0][0] === pts[n - 1][0] && pts[0][1] === pts[n - 1][1] ? pts.slice(0, -1) : pts, strokeTol).curves : fitOpenChainCurves(pts, strokeTol);
				const d = laPath([curves], c.closed);
				if (!d) continue;
				svgElements.push(`<path d="${d}" fill="none" stroke="${detectedInkHex}" stroke-width="${fmt(meanW)}" stroke-linecap="round" stroke-linejoin="round"/>`);
			} else {
				const env = buildEnvelope(pts, widths, c.closed, strokeTol), d = laPath(env, true);
				if (!d) continue;
				svgElements.push(`<path d="${d}" fill="${detectedInkHex}"${env.length > 1 ? ' fill-rule="evenodd"' : ''}/>`);
			}
			if (includeShapes) drawShapes.push({recognized: 'ink', ink: detectedInkHex, cut: true, cutWidth: meanW, pts: sampleCurvesPolyline(c.closed && n >= 6 ? fitRingCurves(pts.slice(0, -1), strokeTol).curves : fitOpenChainCurves(pts, strokeTol), c.closed)});
		}
		report(1);
		const svg = wrapSvg(w, h, w, h, '', svgElements);
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'line-art'}};
	})();
	if (mode === 'bw') return (() => {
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
				const prim = fitted.prim;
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
						const prim = fittedOuter.prim;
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
		const svg = wrapSvg(w, h, w, h, '', svgElements);
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'bw'}};
	})();
	if (mode === 'coloring') return (() => {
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
			thinZhangSuen(skel, 28);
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
			const svg = wrapSvg(w, h, w, h, '', svgElements);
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
		const svg = wrapSvg(w, h, w, h, '', svgElements);
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'coloring'}};
	})();
	if (mode === 'silhouette') return (() => {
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
				const prim = fitted.prim;
				if (fitted.curves.length) emitShapeRecord(prim, [fitted.curves], fillHex, null, [minX, minY, maxX, maxY]);
			} else if (subpaths.length) {
				emitShapeRecord(null, subpaths, fillHex, null, [minX, minY, maxX, maxY]);
			}
		}

		report(1);
		const svg = wrapSvg(w, h, w, h, '', svgElements);
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: svgElements.length ? 1 : 0, shapes: svgElements.length, mode: 'silhouette'}};
	})();
	if (isInkScene) return (() => {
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
		} else if (opaqueCount === total && forcedInkMode !== 'ink' && !isPoster) {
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
		if (opaqueCount === total && !paperGrad && forcedInkMode !== 'ink' && requestedColors !== 2) {
			const spots = [];
			for (let ty = 0; ty < h; ty += 24) for (let tx = 0; tx < w; tx += 24) {
				let count = 0, sx = 0, sy = 0;
				const sum = [0, 0, 0];
				for (let y = ty; y < Math.min(h, ty + 24); y += 2) for (let x = tx; x < Math.min(w, tx + 24); x += 2) { const p = y * w + x; if (paperL[p] - labL[p] > 0.03) continue; count++; sx += x + 0.5; sy += y + 0.5; for (let c = 0; c < 3; c++) sum[c] += workRgba[p * 4 + c]; }
				if (count > 60) spots.push({x: sx / count, y: sy / count, rgb: sum.map(v => v / count)});
			}
			paperGrad = lightOf(spots);
		}
		if (opaqueCount === total) {
			emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], paperHex, isPoster ? null : paperGrad, [0, 0, w, h]);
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
		const inks = [];
		if (levels.length === 1 && !forcedInkMode && splitComponents) {
			const drop = paperL.map((l, p) => l - labL[p] - floorOffset), at = new Int32Array(total).fill(-1), pixels = [];
			for (let p = 0; p < total; p++) if (darkness[p] >= 0.3) { at[p] = pixels.length; pixels.push(p); }
			const around = (p, reach, each) => {
				const x = p % w, y = (p - x) / w;
				for (let ny = Math.max(0, y - reach); ny <= Math.min(h - 1, y + reach); ny++) for (let nx = Math.max(0, x - reach); nx <= Math.min(w - 1, x + reach); nx++) each(ny * w + nx);
			};
			const peak = Float32Array.from(pixels, p => { let most = 0; around(p, 2, q => { most = Math.max(most, drop[q]); }); return most; });
			let press = peak;
			for (let pass = 0; pass < 14; pass++) press = Float32Array.from(pixels, p => { let sum = 0, count = 0; around(p, 1, q => { if (at[q] >= 0) { sum += press[at[q]]; count++; } }); return sum / count; });
			const sorted = Float32Array.from(press).sort(), pick = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
			const count = Math.max(1, Math.min(3, 1 + Math.floor((pick(0.97) - pick(0.05)) / 0.13)));
			let tones = Array.from({length: count}, (_, k) => pick((k + 0.5) / count));
			const nearest = v => tones.reduce((best, tone, k) => Math.abs(tone - v) < Math.abs(tones[best] - v) ? k : best, 0);
			for (let pass = 0; pass < 12; pass++) {
				const sum = tones.map(() => 0), much = tones.map(() => 0);
				for (const v of press) { const k = nearest(v); sum[k] += v; much[k]++; }
				tones = tones.map((tone, k) => much[k] ? sum[k] / much[k] : tone);
			}
			tones = tones.sort((a, b) => a - b).filter((tone, k) => !k || tone - tones[k - 1] > 0.1);
			const tone = Int8Array.from(press, nearest), told = new Uint8Array(pixels.length);
			for (let start = 0; start < pixels.length; start++) {
				if (told[start]) continue;
				const bit = [start], beside = tones.map(() => 0);
				told[start] = 1;
				for (let i = 0; i < bit.length; i++) around(pixels[bit[i]], 1, q => {
					if (at[q] < 0) return;
					if (tone[at[q]] !== tone[start]) beside[tone[at[q]]]++;
					else if (!told[at[q]]) { told[at[q]] = 1; bit.push(at[q]); }
				});
				const most = Math.max(...beside);
				if (bit.length < 14 && most) for (const i of bit) tone[i] = beside.indexOf(most);
			}
			tones.forEach((_, k) => {
				const ink = {field: new Float32Array((w + 2) * (h + 2)), r: 0, g: 0, b: 0, much: 0}, put = p => { const x = p % w; ink.field[((p - x) / w + 1) * (w + 2) + x + 1] = Math.max(0, Math.min(1, drop[p] / own(p))); };
				const own = p => { if (at[p] >= 0) return peak[at[p]]; let most = 0.01; around(p, 1, q => { if (at[q] >= 0) most = Math.max(most, peak[at[q]]); }); return most; };
				let edge = [];
				const seen = new Uint8Array(total);
				pixels.forEach((p, i) => {
					if (tone[i] !== k) return;
					seen[p] = 1; edge.push(p); put(p);
					if (drop[p] >= peak[i] * 0.9) { ink.r += linR[p]; ink.g += linG[p]; ink.b += linB[p]; ink.much++; }
				});
				for (let step = 0; step < 3; step++) {
					const next = [];
					for (const p of edge) around(p, 1, q => { if (seen[q] || (at[q] < 0 ? step : tone[at[q]] < k)) return; seen[q] = 1; put(q); if (at[q] >= 0) next.push(q); });
					edge = next;
				}
				if (ink.much) inks.push(Object.assign(ink, {hex: rgbToHex(linToSrgbByte(ink.r / ink.much), linToSrgbByte(ink.g / ink.much), linToSrgbByte(ink.b / ink.much))}));
			});
			if (inks.length) levels = inks.map(() => 0.4);
		}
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
			const rings = extractContours(inks[li]?.field || field, w, h, 0, 0, lv)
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
				const bbox = comp.bbox.slice(), hex = inks[li]?.hex || layerHex;
				const fittedOuter = fitRingCurves(comp.ring, detailCfg.tolerance);
				if (!fittedOuter.curves.length) continue;
				if (!comp.holes.length) {
					const prim = fittedOuter.prim;
					if (prim) { emitShapeRecord(prim, [fittedOuter.curves], hex, null, bbox); continue; }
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
					emitShapeRecord(null, subpaths, hex, null, bbox);
				}
			}
			if (speckSubpaths.length) emitShapeRecord(null, speckSubpaths, layerHex, null, speckBox);
		}
		report(1);
		const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
		const svg = wrapSvg(w, h, origW, origH, defsMarkup, svgElements);
		return {svg, shapes: drawShapes, width: origW, height: origH, stats: {colors: levels.length + (opaqueCount === total ? 1 : 0), shapes: svgElements.length, mode: tonalSketch ? 'sketch' : 'ink', ...(modeKind && {kind: modeKind, size: modeSize})}};
	})();

	const isPosterCutout = isPoster && opaqueCount < total;
	const activeCfg = isPoster
	? {
		maxAutoColors: Math.round(lerp(5, 14, detailLevel)),
		mergeDe: lerp(0.065, 0.030, detailLevel),
		speck: Math.round(lerp(48, 12, detailLevel)),
		tolerance: lerp(1.05, isPosterCutout ? 0.464 : 0.34, detailLevel),
		bilateralPasses: 3,
		sigmaR: lerp(0.085, 0.048, detailLevel),
		minGradArea: 360,
		}
		: detailCfg;
	let fL = labL, fA = labA, fB = labB;
	if ((isPoster || flatGraphicRatio < 0.65) && activeCfg.bilateralPasses > 0) {
		fL = new Float32Array(labL); fA = new Float32Array(labA); fB = new Float32Array(labB);
		const maxD2 = activeCfg.sigmaR * activeCfg.sigmaR * 6;
		const inv2SigmaR2 = 1 / (2 * activeCfg.sigmaR * activeCfg.sigmaR);
		const expLut = (detailCfg.crackFree || isPoster) ? new Float32Array(257) : null;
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
	for (let p = 0; p < total; p++) {
		if (!opaque[p]) continue;
		let lo = p, hi = p;
		near(p, 1, q => { if (fL[q] < fL[lo]) lo = q; if (fL[q] > fL[hi]) hi = q; });
		if ((fL[hi] - fL[lo]) ** 2 + (fA[hi] - fA[lo]) ** 2 + (fB[hi] - fB[lo]) ** 2 < 0.0064) continue;
		const [t, off, v2] = blendOf(p, lo, hi);
		if (t > 0.004 && t < 0.996 && off < 0.0018 * v2 + 0.00012) isAA[p] = 1;
	}

	if (flatArt) isAA.set(flatArt.blended);

	stairs = !isAA.includes(1);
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
	if (flatArt) centroids.splice(0, Infinity, ...flatArt.seeds.map(p => ({L: labL[p], A: labA[p], B: labB[p], r: linR[p], g: linG[p], b: linB[p]})));
	const K = centroids.length;
	const centL = new Float64Array(K), centA = new Float64Array(K), centB = new Float64Array(K);
	const centR = new Float64Array(K), centG = new Float64Array(K), centBl = new Float64Array(K);
	for (let c = 0; c < K; c++) {
		centL[c] = centroids[c].L; centA[c] = centroids[c].A; centB[c] = centroids[c].B;
		centR[c] = centroids[c].r; centG[c] = centroids[c].g; centBl[c] = centroids[c].b;
	}
	const labels = flatArt ? flatArt.own : new Int16Array(total).fill(-1);
	for (let p = 0; p < total && !flatArt; p++) {
		if (!opaque[p]) continue;
		let best = p && labels[p - 1] > 0 ? labels[p - 1] : 0, bestD = (fL[p] - centL[best]) ** 2 + (fA[p] - centA[best]) ** 2 + (fB[p] - centB[best]) ** 2;
		const pL = fL[p], pA = fA[p], pB = fB[p];
		for (let c = 0; c < K; c++) {
			const dL = pL - centL[c];
			if (dL * dL >= bestD) continue;
			const dA = pA - centA[c], dB = pB - centB[c], d = dL * dL + dA * dA + dB * dB;
			if (d < bestD) { bestD = d; best = c; }
		}
		labels[p] = best;
	}

	if (!flatArt) {
		const nextLabels = new Int16Array(labels), sides = new Map();
		for (let p = 0; p < total; p++) {
			if (!isAA[p]) continue;
			sides.clear();
			near(p, 2, (q, d) => { if (!isAA[q] && !(sides.get(labels[q])?.d <= d)) sides.set(labels[q], {q, d}); });
			const list = [...sides.values()];
			let best = Infinity;
			for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
				const [t, off, v2] = blendOf(p, list[i].q, list[j].q), cost = off + 0.0004 * (list[i].d + list[j].d);
				if (t < -0.05 || t > 1.05 || off > 0.004 * v2 + 0.0004 || cost >= best) continue;
				best = cost;
				nextLabels[p] = labels[t < 0.5 ? list[i].q : list[j].q];
			}
		}
		labels.set(nextLabels);
	}

	if (!flatArt && (isPoster || (subpixelMdl && K > 4 && flatGraphicRatio < 0.75))) {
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

	if (activeCfg.speck > 1 && !flatArt) {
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
	const maxCoalesceStep = isPoster ? 0.027 : (subpixelMdl && K > 32 ? 0.015 : 0.022);
	const minCoalesceLen = subpixelMdl ? 8 : 6;
	const minCoalesceCount = subpixelMdl ? 24 : 20;
	for (const rec of edgeMap.values()) {
		if (rec.len >= minCoalesceLen && (rec.stepSum / rec.len) < maxCoalesceStep && comps[rec.a].count >= minCoalesceCount && comps[rec.b].count >= minCoalesceCount) {
			const ra = ufFind(rec.a), rb = ufFind(rec.b);
			if (ra !== rb) ufParent[rb] = ra;
		}
	}

	function evalMultiStopRamp(samplePts, totVar, coordFn, fixedZeroMin = false) {
		const NUM_STOPS = isPoster ? 4 : (subpixelMdl ? 9 : 5);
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

		const minR2 = isPoster ? 0.85 : (subpixelMdl ? (K > 32 ? 0.89 : 0.81) : 0.80);
		const maxRmse = isPoster ? 0.035 : (subpixelMdl ? (K > 32 ? 0.019 : 0.026) : 0.028);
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
		if (memberComps.length > (isPoster ? (isPosterCutout ? 2 : 5) : 1)) {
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
			const gradFn = (!isPoster && c.count >= activeCfg.minGradArea * 2) ? fitRegionGradient(c.pixels, c.x0, c.y0, c.x1, c.y1) : null;
			regions.push({id: rid, pixels: c.pixels, count: c.count, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, borderTouches: c.borderTouches, gradFn, seed: flatArt && !flatArt.soft(c.label) ? flatArt.seeds[c.label] : null});
		}
	}
	for (const reg of regions) {
		let sr = 0, sg = 0, sb = 0, cnt = 0;
		const px = reg.seed != null && flatArt ? [reg.seed] : reg.pixels, n = px.length;
		for (let i = 0; i < n; i++) {
			const p = px[i];
			if (!isAA[p]) { sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
		}
		if (!cnt) {
			for (let i = 0; i < n; i++) { const p = px[i]; sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
		}
		reg.r = sr / cnt; reg.g = sg / cnt; reg.b = sb / cnt;
		reg.opacity = veil[px[n >> 1]];
		reg.hex = rgbToHex(linToSrgbByte(reg.r), linToSrgbByte(reg.g), linToSrgbByte(reg.b));
	}

	if (isPoster) {
		const toLab = reg => {
			const l = fastCbrt(0.4122214708 * reg.r + 0.5363325363 * reg.g + 0.0514459929 * reg.b);
			const m = fastCbrt(0.2119034982 * reg.r + 0.6806995451 * reg.g + 0.1073969566 * reg.b);
			const s = fastCbrt(0.0883024619 * reg.r + 0.2817188376 * reg.g + 0.6299787005 * reg.b);
			reg.L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
			reg.A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
			reg.B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
		};
		for (const reg of regions) toLab(reg);
		const rUf = Int32Array.from({length: regions.length}, (_, i) => i);
		const rFind = a => { while (rUf[a] !== a) rUf[a] = rUf[rUf[a]], a = rUf[a]; return a; };
		const rDist = (a, b) => Math.hypot(a.L - b.L, (a.A - b.A) * 1.75, (a.B - b.B) * 1.75);
		let didMerge = false;
		if (isPosterCutout && regions.length > 1) {
			for (let pass = 0; pass < 2; pass++) {
				const nbrs = Array.from({length: regions.length}, () => new Set());
				for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
					const p = y * w + x, ra = regionOfPixel[p] >= 0 ? rFind(regionOfPixel[p]) : -1;
					if (ra < 0 || regions[ra].gradFn) continue;
					if (x + 1 < w) { const rb = regionOfPixel[p + 1] >= 0 ? rFind(regionOfPixel[p + 1]) : -1; if (rb >= 0 && ra !== rb && !regions[rb].gradFn) { nbrs[ra].add(rb); nbrs[rb].add(ra); } }
					if (y + 1 < h) { const rb = regionOfPixel[p + w] >= 0 ? rFind(regionOfPixel[p + w]) : -1; if (rb >= 0 && ra !== rb && !regions[rb].gradFn) { nbrs[ra].add(rb); nbrs[rb].add(ra); } }
				}
				const order = regions.map((_, i) => i).filter(i => rUf[i] === i && !regions[i].gradFn).sort((a, b) => regions[a].count - regions[b].count);
				for (const i of order) {
					if (rUf[i] !== i) continue;
					const ri = regions[i];
					let bestNb = -1, bestD = 99;
					for (const nbRaw of nbrs[i]) {
						const nb = rFind(nbRaw);
						if (nb !== i && !regions[nb].gradFn && regions[nb].count >= ri.count) {
							const d = rDist(ri, regions[nb]);
							if (d < bestD) { bestD = d; bestNb = nb; }
						}
					}
					if (bestNb >= 0 && (bestD < 0.014 || (ri.count < 36 && bestD < 0.023))) {
						const rt = regions[bestNb], tot = rt.count + ri.count;
						rt.r = (rt.r * rt.count + ri.r * ri.count) / tot;
						rt.g = (rt.g * rt.count + ri.g * ri.count) / tot;
						rt.b = (rt.b * rt.count + ri.b * ri.count) / tot;
						rt.count = tot; toLab(rt); rUf[i] = bestNb; didMerge = true;
					}
				}
			}
		}
		const activeRoots = [];
		for (let i = 0; i < regions.length; i++) if (rUf[i] === i && !regions[i].gradFn) activeRoots.push(regions[i]);
		activeRoots.sort((a, b) => b.count - a.count);
		const deLim = isPosterCutout ? 0.018 : 0.008, palC = [];
		for (const it of activeRoots) {
			let best = null, bd = deLim;
			for (const pc of palC) {
				const d = Math.hypot(it.L - pc.L, (it.A - pc.A) * 1.75, (it.B - pc.B) * 1.75);
				if (d < bd) { bd = d; best = pc; }
			}
			if (best) {
				const nw = best.w + it.count;
				best.L = (best.L * best.w + it.L * it.count) / nw; best.A = (best.A * best.w + it.A * it.count) / nw; best.B = (best.B * best.w + it.B * it.count) / nw;
				best.r = (best.r * best.w + it.r * it.count) / nw; best.g = (best.g * best.w + it.g * it.count) / nw; best.b = (best.b * best.w + it.b * it.count) / nw;
				best.w = nw; it.cl = best;
			} else {
				const cl = {w: it.count, L: it.L, A: it.A, B: it.B, r: it.r, g: it.g, b: it.b};
				palC.push(cl); it.cl = cl;
			}
		}
		for (const pc of palC) pc.hex = rgbToHex(linToSrgbByte(pc.r), linToSrgbByte(pc.g), linToSrgbByte(pc.b));
		for (const it of activeRoots) { it.r = it.cl.r; it.g = it.cl.g; it.b = it.cl.b; it.hex = it.cl.hex; }
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const p = y * w + x, r0 = regionOfPixel[p]; if (r0 < 0) continue;
			const ra = rFind(r0); if (regions[ra].gradFn) continue;
			if (x + 1 < w && regionOfPixel[p + 1] >= 0) { const rb = rFind(regionOfPixel[p + 1]); if (ra !== rb && !regions[rb].gradFn && regions[ra].hex === regions[rb].hex) { rUf[rb] = ra; didMerge = true; } }
			if (y + 1 < h && regionOfPixel[p + w] >= 0) { const rb = rFind(regionOfPixel[p + w]); if (ra !== rb && !regions[rb].gradFn && regions[ra].hex === regions[rb].hex) { rUf[rb] = ra; didMerge = true; } }
		}
		if (didMerge) {
			const remap = new Int32Array(regions.length).fill(-1), newRegs = [];
			for (let p = 0; p < total; p++) {
				const r0 = regionOfPixel[p]; if (r0 < 0) continue;
				const root = rFind(r0);
				let nid = remap[root];
				if (nid < 0) {
					nid = newRegs.length; remap[root] = nid;
					const sr = regions[root];
					newRegs.push({id: nid, pixels: null, _list: [], count: 0, x0: w, y0: h, x1: 0, y1: 0, borderTouches: 0, gradFn: sr.gradFn, r: sr.r, g: sr.g, b: sr.b, hex: sr.hex});
				}
				regionOfPixel[p] = nid;
				const nr = newRegs[nid], x = p % w, y = (p - x) / w;
				nr._list.push(p);
				if (x < nr.x0) nr.x0 = x; if (x + 1 > nr.x1) nr.x1 = x + 1;
				if (y < nr.y0) nr.y0 = y; if (y + 1 > nr.y1) nr.y1 = y + 1;
				if (x === 0 || y === 0 || x === w - 1 || y === h - 1) nr.borderTouches++;
			}
			for (const nr of newRegs) { nr.pixels = Int32Array.from(nr._list); nr.count = nr.pixels.length; nr._list = null; }
			regions.length = 0; for (const nr of newRegs) regions.push(nr);
		}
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

	if (bgRegion && pageLight && !isPoster) for (const reg of regions) if (reg.hex === bgRegion.hex) reg.gradFn = pageLight;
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
	const sharedRefined = new Float32Array(maxGrid), sharedCovered = new Float32Array(maxGrid);
	const sharedExt = new Int32Array(maxGrid);
	const sharedPocket = new Int32Array(total);
	const sharedQ = new Int32Array(maxGrid);
	const sharedCand = new Int32Array(total);
	const sharedPocketList = new Int32Array(total);
	const sharedVisit = new Int32Array(maxGrid);
	const sharedActiveGps = new Int32Array(total);
	const sharedTouched = new Int32Array(maxGrid);
	const sharedActiveCells = new Int32Array(maxGrid);
	const sharedRowMin = new Int32Array(h + 8), sharedRowMax = new Int32Array(h + 8);
	const sharedColMin = new Int32Array(w + 8), sharedColMax = new Int32Array(w + 8);
	let stampCounter = 0, visitCounter = 0;

	const silField = isPosterCutout ? new Float32Array((w + 2) * (h + 2)) : null;
	if (silField) {
		const GW = w + 2;
		let softCnt = 0;
		for (let p = 0; p < total; p++) { const a = workRgba[p * 4 + 3]; if (a > 0 && a < 255) softCnt++; }
		const useSoft = softCnt > Math.sqrt(opaqueCount) * 0.35, cut = 112 / 255;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const p = y * w + x, o0 = opaque[p];
			if (useSoft) {
				const a = workRgba[p * 4 + 3] / 255;
				silField[(y + 1) * GW + (x + 1)] = o0 ? Math.max(0.505, Math.min(0.995, 0.5 + 0.5 * ((a - cut) / (1 - cut)))) : Math.min(0.495, Math.max(0.005, 0.5 * (a / cut)));
			} else {
				let s = 0, ws = 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy, wt = (!dx && !dy) ? 5 : (!dx || !dy) ? 2 : 1;
					s += (nx >= 0 && nx < w && ny >= 0 && ny < h ? opaque[ny * w + nx] : 0) * wt; ws += wt;
				}
				silField[(y + 1) * GW + (x + 1)] = o0 ? Math.max(0.505, s / ws) : Math.min(0.495, s / ws);
			}
		}
	}
	const mixes = new Map();
	const mixOf = hex => { let m = mixes.get(hex); if (!m) mixes.set(hex, m = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)); return m; };
	function traceSingleRegion(reg, rankFloor, pixLayer = null) {
		const isHi = gp => pixLayer ? pixLayer[gp] > rankFloor : (regionOfPixel[gp] >= 0 && orderRank[regionOfPixel[gp]] > rankFloor && regions[regionOfPixel[gp]].opacity === 1);
		const underSteps = isPoster ? (isPosterCutout && !(pixLayer && reg.narrowBridge) ? 1 : (isPosterCutout ? 3 : 2)) : (detailCfg.crackFree && activeCfg.tolerance > 0.3 ? Math.ceil(activeCfg.tolerance * 2) : flatArt ? 0 : 1);
		const pad = 1 + underSteps;
		const bx0 = Math.max(0, reg.x0 - pad), by0 = Math.max(0, reg.y0 - pad);
		const bx1 = Math.min(w, reg.x1 + pad), by1 = Math.min(h, reg.y1 + pad);
		const bw = bx1 - bx0, bh = by1 - by0;
		const W = bw + 2, H = bh + 2, gridLen = W * H;
		const field = sharedField, refined = sharedRefined, covered = sharedCovered;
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

		if (!pixLayer && bw >= 6 && bh >= 6 && reg.pixels.length >= 8) {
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
						if (rid < 0 || orderRank[rid] <= rankFloor || regions[rid].opacity < 1) allHigher = false;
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

		const safeCover = gp => {
			if (!isHi(gp)) return false;
			const x = gp % w, y = (gp - x) / w;
			if (silField && (x === 0 || x === w - 1 || y === 0 || y === h - 1)) return false;
			const ok = q => stampBuf[q] === myStamp || (pixLayer ? pixLayer[q] >= rankFloor : isHi(q));
			return (x === 0 || ok(gp - 1)) && (x + 1 === w || ok(gp + 1)) && (y === 0 || ok(gp - w)) && (y + 1 === h || ok(gp + w));
		};
		const deepCover = gp => {
			if (!isHi(gp)) return false;
			const x = gp % w, y = (gp - x) / w;
			if (x === 0 || x === w - 1 || y === 0 || y === h - 1) return false;
			return isHi(gp - 1) && isHi(gp + 1) && isHi(gp - w) && isHi(gp + w);
		};
		if (underSteps > 0) {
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

		if (pixLayer && bw >= 4 && bh >= 4 && activeLen >= 8) {
			const boxes = (activeLen * 10 >= bw * bh || !reg.regs) ? [{x0: bx0, y0: by0, x1: bx1, y1: by1}] : reg.regs.filter(rg => rg.count >= 12 && (rg.x1 - rg.x0) >= 4 && (rg.y1 - rg.y0) >= 4 && rg.count * 16 >= (rg.x1 - rg.x0) * (rg.y1 - rg.y0));
			for (const b of boxes) {
				const rx0 = Math.max(bx0, b.x0 - pad), ry0 = Math.max(by0, b.y0 - pad), rx1 = Math.min(bx1, b.x1 + pad), ry1 = Math.min(by1, b.y1 + pad);
				const rbw = rx1 - rx0 + 2, rbh = ry1 - ry0 + 2, extM = ++visitCounter;
				let qsp = 0;
				for (let ly = 0; ly < rbh; ly++) {
					const bRow = ly * rbw, fy = (ry0 - by0) + ly, gy = ry0 + ly - 1;
					for (let lx = 0; lx < rbw; lx++) {
						const fx = (rx0 - bx0) + lx, fIdx = fy * W + fx;
						if (lx > 0 && ly > 0 && lx < rbw - 1 && ly < rbh - 1 && field[fIdx] >= 0.5) continue;
						if (lx === 0 || ly === 0 || lx === rbw - 1 || ly === rbh - 1 || pixLayer[gy * w + rx0 + lx - 1] < rankFloor) { sharedExt[bRow + lx] = extM; sharedQ[qsp++] = bRow + lx; }
					}
				}
				while (qsp > 0) {
					const idx = sharedQ[--qsp], lx = idx % rbw, ly = (idx - lx) / rbw;
					for (let dy = -1; dy <= 1; dy++) {
						const ny = ly + dy; if (ny <= 0 || ny >= rbh - 1) continue;
						const fy = (ry0 - by0) + ny;
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const nx = lx + dx; if (nx <= 0 || nx >= rbw - 1) continue;
							const nIdx = ny * rbw + nx;
							if (sharedExt[nIdx] !== extM && field[fy * W + (rx0 - bx0) + nx] < 0.5) { sharedExt[nIdx] = extM; sharedQ[qsp++] = nIdx; }
						}
					}
				}
				for (let ly = 1; ly < rbh - 1; ly++) {
					const bRow = ly * rbw, fy = (ry0 - by0) + ly, gyRow = (ry0 + ly - 1) * w + rx0 - 1;
					for (let lx = 1; lx < rbw - 1; lx++) {
						const fIdx = fy * W + (rx0 - bx0) + lx;
						if (field[fIdx] < 0.5 && sharedExt[bRow + lx] !== extM) { const gp = gyRow + lx; field[fIdx] = 1; refined[fIdx] = 1; stampBuf[gp] = myStamp; sharedActiveGps[activeLen++] = gp; }
					}
				}
			}
		}
		const sparse = activeLen * 8 < bw * bh;
		const mine = mixOf(reg.hex), measured = !silField && flatGraphicRatio > 0.3;
		const share = [0, 0, 0], shareOf = (gp, other) => {
			const out = mixOf(other), vx = mine[0] - out[0], vy = mine[1] - out[1], vz = mine[2] - out[2], v2 = vx * vx + vy * vy + vz * vz;
			const ux = mixR[gp] - out[0], uy = mixG[gp] - out[1], uz = mixB[gp] - out[2], alpha = v2 ? (ux * vx + uy * vy + uz * vz) / v2 : 0;
			share[0] = Math.max(0, Math.min(1, alpha)); share[1] = (ux - alpha * vx) ** 2 + (uy - alpha * vy) ** 2 + (uz - alpha * vz) ** 2; share[2] = v2;
			return share;
		};
		const refineAt = (lx, ly) => {
			const gx = bx0 + lx, gy = by0 + ly, gp = gy * w + gx;
			const fIdx = (ly + 1) * W + (lx + 1);
			const inside = field[fIdx] >= 0.5;
			covered[fIdx] = inside ? 1 : 0;
			if (!measured && (field[fIdx - 1] >= 0.5) === inside && (field[fIdx + 1] >= 0.5) === inside && (field[fIdx - W] >= 0.5) === inside && (field[fIdx + W] >= 0.5) === inside) return;
			let touchesOther = false, touchesOur = false, extRid = -1, higherNeighbor = false;
			if (gx > 0) {
				if (lx > 0 && field[fIdx - 1] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp - 1]; if (nr >= 0) { extRid = nr; if (isHi(gp - 1)) higherNeighbor = true; } }
			}
			if (gx + 1 < w) {
				if (lx + 1 < bw && field[fIdx + 1] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp + 1]; if (nr >= 0) { extRid = nr; if (isHi(gp + 1)) higherNeighbor = true; } }
			}
			if (gy > 0) {
				if (ly > 0 && field[fIdx - W] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp - w]; if (nr >= 0) { extRid = nr; if (isHi(gp - w)) higherNeighbor = true; } }
			}
			if (gy + 1 < h) {
				if (ly + 1 < bh && field[fIdx + W] >= 0.5) touchesOur = true;
				else { touchesOther = true; const nr = regionOfPixel[gp + w]; if (nr >= 0) { extRid = nr; if (isHi(gp + w)) higherNeighbor = true; } }
			}
			if (silField && !opaque[gp]) {
				if (touchesOur) refined[fIdx] = silField[(gy + 1) * (w + 2) + (gx + 1)];
				return;
			}
			if (silField && inside && touchesOther && extRid < 0 && !higherNeighbor) {
				refined[fIdx] = silField[(gy + 1) * (w + 2) + (gx + 1)];
				return;
			}
			let corner = -1;
			if (measured && isAA[gp] && (inside ? !touchesOther : !touchesOur)) for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
				const nx = lx + dx, ny = ly + dy;
				if (nx >= 0 && ny >= 0 && nx < bw && ny < bh && (field[(ny + 1) * W + nx + 1] >= 0.5) !== inside) corner = gp + dy * w + dx;
			}
			if (corner >= 0) {
				const rid = regionOfPixel[inside ? corner : gp];
				if (rid >= 0 && !isHi(inside ? corner : gp)) covered[fIdx] = shareOf(gp, regions[rid].hex)[0];
				else if (rid < 0) covered[fIdx] = Math.min(1, workRgba[gp * 4 + 3] / 255 / veil[gp]);
				return;
			}
			const solid = Math.min(1, workRgba[gp * 4 + 3] / 255 / veil[gp]);
			if (!silField && solid < 1 && (inside ? touchesOther : touchesOur && !opaque[gp])) {
				covered[fIdx] = solid;
				refined[fIdx] = inside ? Math.max(0.505, solid) : Math.min(0.495, solid);
				return;
			}
			const outRid = inside ? extRid : regionOfPixel[gp];
			if (inside ? !touchesOther || higherNeighbor : !touchesOur) return;
			if (outRid < 0) return;
			if (!inside && isHi(gp)) { refined[fIdx] = isPoster ? (deepCover(gp) ? 0.78 : 0.54) : 0.82; covered[fIdx] = 1; return; }
			const [alpha, off, v2] = shareOf(gp, regions[outRid].hex);
			if (v2 < 1.5e-4 || (!isAA[gp] && (!subpixelMdl || off > 0.015 * v2 + 0.0008))) return;
			covered[fIdx] = alpha;
			refined[fIdx] = inside ? Math.max(0.505, Math.min(1, alpha)) : Math.max(0, Math.min(0.495, alpha));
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

		const rings = extractContours(refined, bw, bh, bx0, by0, 0.5, sparse ? sharedActiveCells : null, activeCellsLen, measured ? covered : null);
		if (measured && gridLen < 4000 && modeSize !== 'small') settleRings(rings, covered, W, H, bx0, by0);
		if (sparse) {
			for (let i = 0; i < activeLen; i++) {
				const p = sharedActiveGps[i], lx = (p % w) - bx0 + 1, ly = ((p / w) | 0) - by0 + 1;
				const fIdx = ly * W + lx;
				field[fIdx] = 0;
				refined[fIdx] = 0;
				covered[fIdx] = 0;
			}
			for (let i = 0; i < touchedLen; i++) {
				const fIdx = sharedTouched[i];
				field[fIdx] = 0;
				refined[fIdx] = 0;
				covered[fIdx] = 0;
			}
		} else {
			field.fill(0, 0, gridLen);
			refined.fill(0, 0, gridLen);
			covered.fill(0, 0, gridLen);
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
		const isUnder = (x, y) => pixLayer ? deepCover(Math.max(1, Math.min(h - 2, Math.round(y))) * w + Math.max(1, Math.min(w - 2, Math.round(x)))) : false;
		const tagUnder = curves => { if (pixLayer) for (const seg of curves) seg[4] = isUnder(seg[0][0], seg[0][1]) && isUnder(seg[3][0], seg[3][1]) && isUnder((seg[0][0] + seg[3][0]) * 0.5, (seg[0][1] + seg[3][1]) * 0.5); return curves; };
		const spanTolFn = isPoster ? (run, baseTol) => {
			if (run.length < 4) return baseTol;
			for (let k = 1; k < run.length - 1; k++) if (!isUnder(run[k][0], run[k][1])) return baseTol;
			return baseTol * 4.2;
		} : null;
		const tolerance = measured && gridLen < 600 ? activeCfg.tolerance / 2 : activeCfg.tolerance;
		if (rings.length === 1 && !reg.multi) {
			const fitted = fitRingCurves(rings[0], tolerance, spanTolFn);
			const prim = fitted.prim;
			return {prim, subpaths: fitted.curves.length ? [tagUnder(fitted.curves)] : [], bbox: [minX, minY, maxX, maxY], hasHole: false};
		}
		const subpaths = [];
		let hasHole = false;
		for (const ring of rings) {
			if (ringSignedArea(ring) < 0) hasHole = true;
			const fitted = fitRingCurves(ring, tolerance, spanTolFn);
			if (fitted.curves.length) subpaths.push(tagUnder(fitted.curves));
		}
		return subpaths.length ? {prim: null, subpaths, bbox: [minX, minY, maxX, maxY], hasHole} : null;
	}
	for (const {field, hex, most} of shadows) {
		const steps = 2 * Math.max(1, Math.min(8, Math.floor(most / 0.052)));
		let under = 0;
		for (let k = 1; k <= steps; k++) {
			const reach = most * k / steps, box = [w, h, 0, 0], drawn = drawShapes.length;
			const rings = extractContours(field, w, h, 0, 0, (under + reach) / 2).filter(ring => Math.abs(ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - y * ring[(i + 1) % ring.length][0], 0)) > 60);
			for (const ring of rings) for (const [x, y] of ring) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
			const fitted = rings.map(ring => fitRingCurves(ring, 0.7));
			if (fitted.length) emitShapeRecord(fitted.length === 1 ? fitted[0].prim : null, fitted.map(ring => ring.curves), hex, null, box, (reach - under) / (1 - under));
			if (drawShapes.length > drawn) { if (k % 2) drawShapes.length = drawn; else drawShapes[drawn].opacity = Math.max(0.05, 1 - (1 - reach) / (1 - most * (k - 2) / steps)); }
			under = reach;
		}
	}

	if (isPoster) {
		const layers = [], covL = new Int16Array(total).fill(-1);
		for (let i = 0; i < ordered.length; i++) {
			const reg = ordered[i];
			if (reg === bgRegion) continue;
			let minL = 0;
			const px = reg.pixels;
			for (let k = 0; k < px.length; k++) {
				const p = px[k], x = p % w, y = (p - x) / w;
				const chk = q => { const l = covL[q]; if (l >= minL && (reg.gradFn || layers[l].gradReg || layers[l].hex !== reg.hex)) minL = l + 1; };
				if (x > 0) chk(p - 1); if (x + 1 < w) chk(p + 1);
				if (y > 0) chk(p - w); if (y + 1 < h) chk(p + w);
			}
			for (let l = minL; l < layers.length; l++) {
				const L = layers[l];
				if ((reg.gradFn || L.gradReg || L.hex !== reg.hex) && L.boxes.some(b => reg.x0 > b.x0 && reg.x1 < b.x1 && reg.y0 > b.y0 && reg.y1 < b.y1)) minL = l + 1;
			}
			let t = -1;
			if (reg.gradFn) { t = layers.length; layers.push({gradReg: reg, rank: i, boxes: [reg]}); }
			else {
				for (let l = minL; l < layers.length; l++) if (!layers[l].gradReg && layers[l].hex === reg.hex) { t = l; break; }
				if (t < 0) { t = layers.length; layers.push({hex: reg.hex, r: reg.r, g: reg.g, b: reg.b, regs: [reg], boxes: [reg], count: reg.count, x0: reg.x0, y0: reg.y0, x1: reg.x1, y1: reg.y1}); }
				else {
					const L = layers[t]; L.regs.push(reg); L.boxes.push(reg); L.count += reg.count;
					if (reg.x0 < L.x0) L.x0 = reg.x0; if (reg.y0 < L.y0) L.y0 = reg.y0;
					if (reg.x1 > L.x1) L.x1 = reg.x1; if (reg.y1 > L.y1) L.y1 = reg.y1;
				}
			}
			for (let k = 0; k < px.length; k++) covL[px[k]] = t;
		}
		const zLayer = new Int32Array(regions.length).fill(-1);
		for (let li = 0; li < layers.length; li++) {
			if (layers[li].gradReg) zLayer[layers[li].gradReg.id] = li;
			else for (const rg of layers[li].regs) zLayer[rg.id] = li;
		}
		const pixLayer = new Int32Array(total).fill(-1);
		for (let p = 0; p < total; p++) { const rid = regionOfPixel[p]; if (rid >= 0 && (!bgRegion || rid !== bgRegion.id)) pixLayer[p] = zLayer[rid]; }
		if (bgRegion) emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], bgRegion.hex, bgRegion.gradFn, [0, 0, w, h]);
		for (let li = 0; li < layers.length; li++) {
			if ((li & 7) === 0) report(0.72 + 0.26 * (li / Math.max(1, layers.length)));
			const L = layers[li];
			if (L.gradReg) { const tr = traceSingleRegion(L.gradReg, li, pixLayer); if (tr) emitShapeRecord(tr.prim, tr.subpaths, L.gradReg.hex, L.gradReg.gradFn, tr.bbox, 1, tr.hasHole ?? false); continue; }
			let pixels = L.regs[0].pixels;
			if (L.regs.length > 1) { pixels = new Int32Array(L.count); let off = 0; for (const rg of L.regs) { pixels.set(rg.pixels, off); off += rg.count; } }
			const narrowBridge = L.regs.length > 1 && layers.length <= 4;
			const tr = traceSingleRegion({pixels, count: L.count, x0: L.x0, y0: L.y0, x1: L.x1, y1: L.y1, r: L.r, g: L.g, b: L.b, hex: L.hex, multi: L.regs.length > 1, regs: L.regs, narrowBridge}, li, pixLayer);
			if (tr) emitShapeRecord(tr.prim, tr.subpaths, L.hex, null, tr.bbox, 1, tr.hasHole ?? false);
		}
	} else for (let i = 0; i < ordered.length; i++) {
		if ((i & 31) === 0) report(0.72 + 0.26 * (i / ordered.length));
		const reg = ordered[i];
		if (reg === bgRegion) {
			emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], reg.hex, reg.gradFn, [0, 0, w, h]);
			continue;
		}
		const traced = traceSingleRegion(reg, i);
		if (!traced) continue;

		emitShapeRecord(traced.prim, traced.subpaths, reg.hex, reg.gradFn, traced.bbox, reg.opacity);
	}

	report(1);
	const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
	const svg = wrapSvg(w, h, origW, origH, defsMarkup, svgElements);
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
