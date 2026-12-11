// SPDX-License-Identifier: AGPL-3.0-only

function traceKernel(rgba, width, height, rawOptions = {}, onProgress = null) {
	const w = width | 0, h = height | 0, total = w * h;
	if (!(w > 0 && h > 0) || !rgba || rgba.length < total * 4) {
		throw new Error('Invalid image buffer for SVG trace.');
	}
	const detailName = !rawOptions.mode && (rawOptions.detail === 'low' || rawOptions.detail === 'medium') ? rawOptions.detail : 'high';
	const TRACE_KINDS = {
		photo: {full: {tolerance: 0.8, speck: 16}, small: {tolerance: 1.6, speck: 40}},
		logo: {full: {tolerance: 0.24, speck: 16, mergeDe: 0.042, maxAutoColors: 12}, small: {tolerance: 0.8, speck: 5, mergeDe: 0.042, maxAutoColors: 12}},
		text: {full: {tolerance: 0.24, speck: 16, mergeDe: 0.042, maxAutoColors: 12}, small: {tolerance: 0.45, speck: 5, mergeDe: 0.042, maxAutoColors: 12}},
	};
	function classifyPicture() {
		const seen = new Map(); let counted = 0, edges = 0, texture = 0, pairs = 0;
		const lum = p => rgba[p * 4] * 0.299 + rgba[p * 4 + 1] * 0.587 + rgba[p * 4 + 2] * 0.114;
		for (let p = 0; p < total; p++) {
			if (rgba[p * 4 + 3] < 96) continue;
			counted++;
			const key = ((rgba[p * 4] >> 4) << 8) | ((rgba[p * 4 + 1] >> 4) << 4) | (rgba[p * 4 + 2] >> 4);
			seen.set(key, (seen.get(key) || 0) + 1);
			const x = p % w;
			for (const q of [x + 1 < w ? p + 1 : -1, p + w < total ? p + w : -1]) {
				if (q < 0 || rgba[q * 4 + 3] < 96) continue;
				pairs++;
				const d = Math.abs(lum(p) - lum(q));
				if (d > 24) edges++; else if (d > 3) texture++;
			}
		}
		if (!counted || !pairs) return 'logo';
		const top8 = [...seen.values()].sort((u, v) => v - u).slice(0, 8).reduce((u, v) => u + v, 0) / counted;
		if (texture / pairs >= 0.10 && top8 < 0.7) return 'photo';
		return edges / pairs >= 0.025 ? 'text' : 'logo';
	}
	const modeKnob = rawOptions.mode === 'auto' || (rawOptions.mode && TRACE_KINDS[rawOptions.mode]) ? rawOptions.mode : null;
	const modeKind = modeKnob === 'auto' ? classifyPicture() : modeKnob;
	const modeSize = rawOptions.size === 'small' ? 'small' : 'full';
	const modeTune = modeKind ? TRACE_KINDS[modeKind][modeSize] : null;
	const baseCfg = detailName === 'low'
		? {maxAutoColors: 10, mergeDe: 0.042, speck: 16, tolerance: 0.9, bilateralPasses: 2, sigmaR: 0.055, minGradArea: 180}
		: detailName === 'medium'
			? {maxAutoColors: 18, mergeDe: 0.024, speck: 5, tolerance: 0.45, bilateralPasses: 1, sigmaR: 0.04, minGradArea: 120}
			: {maxAutoColors: 32, mergeDe: 0.013, speck: 2, tolerance: 0.24, bilateralPasses: 1, sigmaR: 0.028, minGradArea: 84};
	const detailCfg = modeTune || rawOptions.tune ? {...baseCfg, ...modeTune, ...rawOptions.tune} : baseCfg;

	const wantShapes = rawOptions.shapes !== false;
	const requestedColors = rawOptions.colors === 'auto' || rawOptions.colors == null
		? 'auto'
		: Math.max(2, Math.min(64, Math.round(Number(rawOptions.colors) || 16)));
	const report = fraction => { if (typeof onProgress === 'function') onProgress(Math.max(0, Math.min(1, fraction))); };
	report(0.02);

	const srgbToLin = new Float32Array(256);
	for (let i = 0; i < 256; i++) {
		const v = i / 255;
		srgbToLin[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	}
	const linToSrgbByte = v => {
		const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
		return Math.max(0, Math.min(255, Math.round(c * 255)));
	};
	const hex2 = n => (n & 255).toString(16).padStart(2, '0');
	const rgbToHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);
	const fmt = n => {
		const r = Math.round(n * 10) / 10;
		return Object.is(r, -0) ? '0' : String(r);
	};

	const linR = new Float32Array(total), linG = new Float32Array(total), linB = new Float32Array(total);
	const labL = new Float32Array(total), labA = new Float32Array(total), labB = new Float32Array(total);
	const opaque = new Uint8Array(total);
	let opaqueCount = 0, exactSameNeighbors = 0, neighborPairs = 0;

	for (let p = 0; p < total; p++) {
		const o = p * 4, a = rgba[o + 3];
		if (a < 96) continue;
		opaque[p] = 1;
		opaqueCount++;
		const r = srgbToLin[rgba[o]], g = srgbToLin[rgba[o + 1]], b = srgbToLin[rgba[o + 2]];
		linR[p] = r; linG[p] = g; linB[p] = b;
		const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
		const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
		const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
		labL[p] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
		labA[p] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
		labB[p] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
		const x = p % w;
		if (x > 0 && opaque[p - 1]) {
			neighborPairs++;
			if (rgba[o] === rgba[o - 4] && rgba[o + 1] === rgba[o - 3] && rgba[o + 2] === rgba[o - 2]) exactSameNeighbors++;
		}
	}

	if (!opaqueCount) {
		return {
			svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1"/>`,
			shapes: [], width: w, height: h, stats: {colors: 0, shapes: 0, mode: 'empty'},
		};
	}

	const stride = Math.max(1, Math.floor(total / 32768));
	const sampleChroma = [], sampleL = [];
	for (let p = 0; p < total; p += stride) {
		if (!opaque[p]) continue;
		sampleChroma.push(Math.hypot(labA[p], labB[p]));
		sampleL.push(labL[p]);
	}
	sampleChroma.sort((a, b) => a - b);
	sampleL.sort((a, b) => a - b);
	const p98Chroma = sampleChroma[Math.min(sampleChroma.length - 1, Math.floor(sampleChroma.length * 0.98))] || 0;
	const p02L = sampleL[Math.floor(sampleL.length * 0.02)] || 0;
	const p98L = sampleL[Math.min(sampleL.length - 1, Math.floor(sampleL.length * 0.98))] || 1;
	const flatGraphicRatio = neighborPairs > 0 ? exactSameNeighbors / neighborPairs : 0;
	const isInkScene = opaqueCount === total && (requestedColors === 2 ||
		(requestedColors === 'auto' && p98Chroma < 0.028 && p98L - p02L > 0.28 && flatGraphicRatio < 0.92));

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

	const maxEdges = (w + 3) * (h + 3) * 2;
	const cEdgeStamp = new Int32Array(maxEdges);
	const cNextEdge = new Int32Array(maxEdges);
	const cPtStamp = new Int32Array(maxEdges);
	const cPtX = new Float32Array(maxEdges);
	const cPtY = new Float32Array(maxEdges);
	const cVisitStamp = new Int32Array(maxEdges);
	const cStarts = new Int32Array(maxEdges);
	let cGeneration = 0;

	function extractContours(field, bw, bh, bx0, by0, level = 0.5) {
		const W = bw + 2, H = bh + 2;
		const gen = ++cGeneration;
		let startCount = 0;
		const edgeKey = (x, y, e) => e === 0 ? (y * W + x) * 2 : e === 2 ? ((y + 1) * W + x) * 2 : e === 3 ? (y * W + x) * 2 + 1 : (y * W + x + 1) * 2 + 1;
		const storeInterp = (key, x0, y0, x1, y1) => {
			if (cPtStamp[key] === gen) return;
			cPtStamp[key] = gen;
			const a = field[y0 * W + x0], b = field[y1 * W + x1];
			if ((x0 === 0 && x1 === 1 && bx0 === 0 && b >= level) || (x1 === 0 && x0 === 1 && bx0 === 0 && a >= level)) {
				cPtX[key] = 0; cPtY[key] = by0 + y0 - 0.5; return;
			}
			if ((x1 === W - 1 && x0 === bw && bx0 + bw === w && a >= level) || (x0 === W - 1 && x1 === bw && bx0 + bw === w && b >= level)) {
				cPtX[key] = w; cPtY[key] = by0 + y0 - 0.5; return;
			}
			if ((y0 === 0 && y1 === 1 && by0 === 0 && b >= level) || (y1 === 0 && y0 === 1 && by0 === 0 && a >= level)) {
				cPtX[key] = bx0 + x0 - 0.5; cPtY[key] = 0; return;
			}
			if ((y1 === H - 1 && y0 === bh && by0 + bh === h && a >= level) || (y0 === H - 1 && y1 === bh && by0 + bh === h && b >= level)) {
				cPtX[key] = bx0 + x0 - 0.5; cPtY[key] = h; return;
			}
			const t = Math.abs(b - a) > 1e-6 ? Math.max(0.02, Math.min(0.98, (level - a) / (b - a))) : 0.5;
			cPtX[key] = bx0 + (x0 + (x1 - x0) * t) - 0.5;
			cPtY[key] = by0 + (y0 + (y1 - y0) * t) - 0.5;
		};
		const ensureEdgePt = (key, x, y, e) => e === 0 ? storeInterp(key, x, y, x + 1, y) : e === 1 ? storeInterp(key, x + 1, y, x + 1, y + 1) : e === 2 ? storeInterp(key, x, y + 1, x + 1, y + 1) : storeInterp(key, x, y, x, y + 1);
		const link = (x, y, from, to) => {
			const ka = edgeKey(x, y, from), kb = edgeKey(x, y, to);
			cEdgeStamp[ka] = gen;
			cNextEdge[ka] = kb;
			cStarts[startCount++] = ka;
			ensureEdgePt(ka, x, y, from);
			ensureEdgePt(kb, x, y, to);
		};
		for (let y = 0; y < H - 1; y++) {
			let row = y * W, nextRow = row + W;
			for (let x = 0; x < W - 1; x++) {
				const v0 = field[row + x], v1 = field[row + x + 1], v2 = field[nextRow + x + 1], v3 = field[nextRow + x];
				const c = (v0 >= level ? 8 : 0) | (v1 >= level ? 4 : 0) | (v2 >= level ? 2 : 0) | (v3 >= level ? 1 : 0);
				if (c === 0 || c === 15) continue;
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
			}
		}
		const rings = [];
		for (let si = 0; si < startCount; si++) {
			const start = cStarts[si];
			if (cVisitStamp[start] === gen) continue;
			const ring = [];
			for (let cur = start; cEdgeStamp[cur] === gen && cVisitStamp[cur] !== gen; cur = cNextEdge[cur]) {
				cVisitStamp[cur] = gen;
				const cx = Math.max(0, Math.min(w, cPtX[cur]));
				const cy = Math.max(0, Math.min(h, cPtY[cur]));
				if (!ring.length || Math.hypot(cx - ring[ring.length - 1][0], cy - ring[ring.length - 1][1]) > 1e-4) {
					ring.push([cx, cy]);
				}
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

	function chordParams(pts) {
		const u = new Float64Array(pts.length);
		for (let i = 1; i < pts.length; i++) u[i] = u[i - 1] + len2(sub2(pts[i], pts[i - 1]));
		const totalLen = u[pts.length - 1] || 1;
		for (let i = 1; i < pts.length; i++) u[i] /= totalLen;
		u[pts.length - 1] = 1;
		return u;
	}

	function generateBezier(pts, u, t1, t2) {
		const first = pts[0], last = pts[pts.length - 1];
		let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
		for (let i = 0; i < pts.length; i++) {
			const t = u[i], s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t;
			const a1x = t1[0] * b1, a1y = t1[1] * b1, a2x = t2[0] * b2, a2y = t2[1] * b2;
			c00 += a1x * a1x + a1y * a1y;
			c01 += a1x * a2x + a1y * a2y;
			c11 += a2x * a2x + a2y * a2y;
			const k0 = s * s * s + b1, k1 = b2 + t * t * t;
			const tx = pts[i][0] - (first[0] * k0 + last[0] * k1);
			const ty = pts[i][1] - (first[1] * k0 + last[1] * k1);
			x0 += a1x * tx + a1y * ty;
			x1 += a2x * tx + a2y * ty;
		}
		const det = c00 * c11 - c01 * c01, span = len2(sub2(last, first));
		let alpha1 = Math.abs(det) > 1e-9 ? (x0 * c11 - x1 * c01) / det : 0;
		let alpha2 = Math.abs(det) > 1e-9 ? (c00 * x1 - c01 * x0) / det : 0;
		if (alpha1 < span * 1e-4 || alpha2 < span * 1e-4 || alpha1 > span * 2.5 || alpha2 > span * 2.5) {
			alpha1 = alpha2 = span / 3;
		}
		return [first, add2(first, mul2(t1, alpha1)), add2(last, mul2(t2, alpha2)), last];
	}

	function maxBezierError(pts, bez, u) {
		let maxErr = 0, split = pts.length >> 1;
		for (let i = 1; i < pts.length - 1; i++) {
			const q = bezAt(bez, u[i]);
			const dx = q[0] - pts[i][0], dy = q[1] - pts[i][1], e = dx * dx + dy * dy;
			if (e >= maxErr) { maxErr = e; split = i; }
		}
		return [maxErr, split];
	}

	function newtonStep(b, p, t) {
		const s = 1 - t;
		const q = bezAt(b, t);
		const d1x = 3 * ((b[1][0] - b[0][0]) * s * s + 2 * (b[2][0] - b[1][0]) * s * t + (b[3][0] - b[2][0]) * t * t);
		const d1y = 3 * ((b[1][1] - b[0][1]) * s * s + 2 * (b[2][1] - b[1][1]) * s * t + (b[3][1] - b[2][1]) * t * t);
		const d2x = 6 * ((b[2][0] - 2 * b[1][0] + b[0][0]) * s + (b[3][0] - 2 * b[2][0] + b[1][0]) * t);
		const d2y = 6 * ((b[2][1] - 2 * b[1][1] + b[0][1]) * s + (b[3][1] - 2 * b[2][1] + b[1][1]) * t);
		const rx = q[0] - p[0], ry = q[1] - p[1];
		const den = d1x * d1x + d1y * d1y + rx * d2x + ry * d2y;
		return Math.abs(den) > 1e-9 ? Math.max(0, Math.min(1, t - (rx * d1x + ry * d1y) / den)) : t;
	}

	function fitCubicSpan(pts, t1, t2, tol, out, depth = 0) {
		if (pts.length <= 2) {
			const d = len2(sub2(pts[pts.length - 1], pts[0])) / 3;
			out.push([pts[0], add2(pts[0], mul2(t1, d)), add2(pts[pts.length - 1], mul2(t2, d)), pts[pts.length - 1]]);
			return;
		}
		const a = pts[0], b = pts[pts.length - 1], chord = len2(sub2(b, a));
		if (chord > 1e-6) {
			let maxLineOff = 0;
			for (let i = 1; i < pts.length - 1; i++) {
				const off = Math.abs((pts[i][0] - a[0]) * (b[1] - a[1]) - (pts[i][1] - a[1]) * (b[0] - a[0])) / chord;
				if (off > maxLineOff) maxLineOff = off;
			}
			if (maxLineOff <= tol * 0.55) {
				const dir = unit2(sub2(b, a));
				out.push([a, add2(a, mul2(dir, chord / 3)), add2(b, mul2(dir, -chord / 3)), b]);
				return;
			}
		}
		const tol2 = tol * tol;
		let u = chordParams(pts), bez = generateBezier(pts, u, t1, t2);
		let [err, split] = maxBezierError(pts, bez, u);
		if (err <= tol2 || depth >= 12) { out.push(bez); return; }
		if (err <= tol2 * 16) {
			for (let iter = 0; iter < 5; iter++) {
				for (let k = 1; k < pts.length - 1; k++) u[k] = newtonStep(bez, pts[k], u[k]);
				bez = generateBezier(pts, u, t1, t2);
				[err, split] = maxBezierError(pts, bez, u);
				if (err <= tol2) { out.push(bez); return; }
			}
		}
		const prev = pts[Math.max(0, split - 2)], next = pts[Math.min(pts.length - 1, split + 2)];
		const center = unit2(sub2(prev, next));
		fitCubicSpan(pts.slice(0, split + 1), t1, center, tol, out, depth + 1);
		fitCubicSpan(pts.slice(split), [-center[0], -center[1]], t2, tol, out, depth + 1);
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
		const join = list => list.map((v, idx) => (idx && v >= 0 ? ' ' : '') + v).join('');
		for (const curves of subpaths) {
			if (!curves.length) continue;
			let px = Math.round((curves[0][0][0] - ox) * scale);
			let py = Math.round((curves[0][0][1] - oy) * scale);
			let segs = '', last = '', count = 0;
			for (const [a, b, c, e] of curves) {
				const ex = Math.round((e[0] - ox) * scale), ey = Math.round((e[1] - oy) * scale);
				const chord = len2(sub2(e, a));
				const offB = chord > 1e-6 ? Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				const offC = chord > 1e-6 ? Math.abs((c[0] - a[0]) * (e[1] - a[1]) - (c[1] - a[1]) * (e[0] - a[0])) / chord : 0;
				let cmd, nums;
				if (offB < 0.09 && offC < 0.09) {
					if (ex === px && ey === py) continue;
					cmd = 'l'; nums = [ex - px, ey - py];
				} else {
					const bx = Math.round((b[0] - ox) * scale), by = Math.round((b[1] - oy) * scale);
					const cx = Math.round((c[0] - ox) * scale), cy = Math.round((c[1] - oy) * scale);
					if (bx === px && by === py && cx === px && cy === py && ex === px && ey === py) continue;
					cmd = 'c'; nums = [bx - px, by - py, cx - px, cy - py, ex - px, ey - py];
				}
				segs += (cmd === last ? (nums[0] < 0 ? '' : ' ') : cmd) + join(nums);
				last = cmd; px = ex; py = ey; count++;
			}
			if (!count) continue;
			out += 'M' + join([Math.round((curves[0][0][0] - ox) * scale), Math.round((curves[0][0][1] - oy) * scale)]) + segs + 'z';
		}
		return out;
	}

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
				if (wantShapes) drawShapes.push({
					recognized: 'rect', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
					geom: {cx: prim.cx, cy: prim.cy, w: Math.max(1, prim.w), h: Math.max(1, prim.h), rot: 0},
				});
				return;
			}
			if (prim.kind === 'circle') {
				svgElements.push(`<circle cx="${fmt(prim.cx)}" cy="${fmt(prim.cy)}" r="${fmt(prim.r)}" ${fillAttr}${opAttr}/>`);
				if (wantShapes) drawShapes.push({
					recognized: 'circle', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
					geom: {cx: prim.cx, cy: prim.cy, r: Math.max(0.5, prim.r)},
				});
				return;
			}
			if (prim.kind === 'ellipse') {
				svgElements.push(`<ellipse cx="${fmt(prim.cx)}" cy="${fmt(prim.cy)}" rx="${fmt(prim.rx)}" ry="${fmt(prim.ry)}" ${fillAttr}${opAttr}/>`);
				if (wantShapes) drawShapes.push({
					recognized: 'ellipse', style: 'solid', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
					geom: {cx: prim.cx, cy: prim.cy, rx: Math.max(0.5, prim.rx), ry: Math.max(0.5, prim.ry), rot: 0},
				});
				return;
			}
		}
		const svgD = curvesToSvgPath(subpaths);
		if (!svgD) return;
		svgElements.push(`<path d="${svgD}" ${fillAttr}${opAttr} fill-rule="evenodd"/>`);
		if (!wantShapes) return;
		const ox = bbox[0], oy = bbox[1], bw = Math.max(1, bbox[2] - bbox[0]), bh = Math.max(1, bbox[3] - bbox[1]);
		const maxSide = Math.max(bw, bh);
		const scale = Math.max(1, Math.min(16, Math.floor(262144 / maxSide)));
		const ow = Math.max(1, Math.round(bw * scale)), oh = Math.max(1, Math.round(bh * scale));
		const ornD = curvesToOrnamentPath(subpaths, ox, oy, scale);
		if (ornD && ornD.length <= 950000) {
			drawShapes.push({
				recognized: 'ornament', ink: fillHex, ...(opacity < 0.995 ? {opacity} : {}),
				geom: {cx: ox + bw / 2, cy: oy + bh / 2, w: bw, h: bh, rot: 0},
				ornament: {w: ow, h: oh, d: ornD},
			});
		}
	}

	if (isInkScene) {
		const envRadius = Math.max(18, Math.min(64, Math.floor(Math.min(w, h) / 10)));
		const pass1 = boxBlurFloat(labL, envRadius);
		const lifted = new Float32Array(total);
		for (let p = 0; p < total; p++) lifted[p] = Math.max(labL[p], pass1[p]);
		const paperL = boxBlurFloat(lifted, Math.max(8, envRadius >> 1));

		let prSum = 0, pgSum = 0, pbSum = 0, pCnt = 0;
		let irSum = 0, igSum = 0, ibSum = 0, iCnt = 0;
		const hiCut = sampleL[Math.floor(sampleL.length * 0.72)] || 0.85;
		const loCut = sampleL[Math.max(0, Math.floor(sampleL.length * 0.025))] || 0.2;
		for (let p = 0; p < total; p++) {
			if (labL[p] >= hiCut) { prSum += linR[p]; pgSum += linG[p]; pbSum += linB[p]; pCnt++; }
			if (labL[p] <= loCut) { irSum += linR[p]; igSum += linG[p]; ibSum += linB[p]; iCnt++; }
		}
		const pR = pCnt ? prSum / pCnt : 1, pG = pCnt ? pgSum / pCnt : 1, pB = pCnt ? pbSum / pCnt : 1;
		const iR = iCnt ? irSum / iCnt : 0.05, iG = iCnt ? igSum / iCnt : 0.05, iB = iCnt ? ibSum / iCnt : 0.05;
		const paperHex = rgbToHex(linToSrgbByte(pR), linToSrgbByte(pG), linToSrgbByte(pB));

		let paperGrad = null;
		{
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
				const cHex = rgbToHex(linToSrgbByte(centerSumR / centerCnt), linToSrgbByte(centerSumG / centerCnt), linToSrgbByte(centerSumB / centerCnt));
				const eHex = rgbToHex(linToSrgbByte(cornerSumR / cornerCnt), linToSrgbByte(cornerSumG / cornerCnt), linToSrgbByte(cornerSumB / cornerCnt));
				const diff = Math.hypot(centerSumR / centerCnt - cornerSumR / cornerCnt, centerSumG / cornerCnt - cornerSumG / cornerCnt);
				if (cHex !== eHex && diff > 0.025 && requestedColors !== 2) {
					paperGrad = gid => `<radialGradient id="${gid}" cx="50%" cy="50%" r="72%"><stop offset="0%" stop-color="${cHex}"/><stop offset="100%" stop-color="${eHex}"/></radialGradient>`;
				}
			}
		}
		emitShapeRecord({kind: 'rect', x: 0, y: 0, w, h, cx: w / 2, cy: h / 2}, [], paperHex, paperGrad, [0, 0, w, h]);

		const darkness = new Float32Array(total);
		let midTonePixels = 0, inkPixels = 0;
		for (let p = 0; p < total; p++) {
			const span = Math.max(0.14, paperL[p] - loCut);
			const d = Math.max(0, Math.min(1, (paperL[p] - labL[p] - 0.028) / span));
			darkness[p] = d;
			if (d >= 0.18) inkPixels++;
			if (d >= 0.20 && d <= 0.58) midTonePixels++;
		}
		const tonalSketch = requestedColors === 'auto' && inkPixels > 0 && (midTonePixels / inkPixels) > 0.34;
		const levels = tonalSketch ? [0.22, 0.44, 0.68] : [0.43];

		report(0.45);
		for (let li = 0; li < levels.length; li++) {
			const lv = levels[li], nextLv = levels[li + 1] ?? 1.01;
			const field = new Float32Array((w + 2) * (h + 2));
			let bandR = 0, bandG = 0, bandB = 0, bandCnt = 0;
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < w; x++) {
					const p = y * w + x, d = darkness[p];
					field[(y + 1) * (w + 2) + (x + 1)] = d;
					if (d >= lv && (li === levels.length - 1 || d < nextLv)) {
						bandR += linR[p]; bandG += linG[p]; bandB += linB[p]; bandCnt++;
					}
				}
			}
			const layerHex = bandCnt > 0
				? rgbToHex(linToSrgbByte(bandR / bandCnt), linToSrgbByte(bandG / bandCnt), linToSrgbByte(bandB / bandCnt))
				: rgbToHex(linToSrgbByte(iR), linToSrgbByte(iG), linToSrgbByte(iB));
			const rings = extractContours(field, w, h, 0, 0, lv)
				.filter(r => Math.abs(ringSignedArea(r)) >= (detailName === 'high' ? 1.0 : detailCfg.speck * 0.5));
			if (!rings.length) continue;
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
		}
		report(1);
		const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${defsMarkup}${svgElements.join('')}</svg>`;
		return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: levels.length + 1, shapes: svgElements.length, mode: tonalSketch ? 'sketch' : 'ink', ...(modeKind && {kind: modeKind, size: modeSize})}};
	}

	let fL = labL, fA = labA, fB = labB;
	if (flatGraphicRatio < 0.65 && detailCfg.bilateralPasses > 0) {
		fL = new Float32Array(labL); fA = new Float32Array(labA); fB = new Float32Array(labB);
		const inv2SigmaR2 = 1 / (2 * detailCfg.sigmaR * detailCfg.sigmaR);
		for (let pass = 0; pass < detailCfg.bilateralPasses; pass++) {
			const nL = new Float32Array(fL), nA = new Float32Array(fA), nB = new Float32Array(fB);
			for (let y = 1; y < h - 1; y++) {
				for (let x = 1; x < w - 1; x++) {
					const p = y * w + x;
					if (!opaque[p]) continue;
					const cL = fL[p], cA = fA[p], cB = fB[p];
					let sL = cL, sA = cA, sB = cB, wSum = 1;
					for (let dy = -1; dy <= 1; dy++) {
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const q = (y + dy) * w + (x + dx);
							if (!opaque[q]) continue;
							const dL = fL[q] - cL, dA = fA[q] - cA, dB = fB[q] - cB;
							const d2 = dL * dL + dA * dA + dB * dB;
							if (d2 > detailCfg.sigmaR * detailCfg.sigmaR * 6) continue;
							const sw = dx && dy ? 0.6 : 0.85;
							const wt = sw * Math.exp(-d2 * inv2SigmaR2);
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
		for (let x = 1; x < w - 1; x++) {
			const p = y * w + x;
			if (!opaque[p]) continue;
			let minP = p, maxP = p, minVal = fL[p], maxVal = fL[p];
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					const q = (y + dy) * w + (x + dx);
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

	const binsMap = new Map();
	const addPixelToBins = (p) => {
		const bL = Math.max(0, Math.min(31, (fL[p] * 31.99) | 0));
		const bA = Math.max(0, Math.min(31, ((fA[p] + 0.4) * 39.99) | 0));
		const bB = Math.max(0, Math.min(31, ((fB[p] + 0.4) * 39.99) | 0));
		const key = (bL << 10) | (bA << 5) | bB;
		let row = binsMap.get(key);
		if (!row) {
			row = {count: 0, L: 0, A: 0, B: 0, r: 0, g: 0, b: 0};
			binsMap.set(key, row);
		}
		row.count++;
		row.L += fL[p]; row.A += fA[p]; row.B += fB[p];
		row.r += linR[p]; row.g += linG[p]; row.b += linB[p];
	};
	let interiorAdded = 0;
	for (let p = 0; p < total; p++) {
		if (opaque[p] && !isAA[p]) { addPixelToBins(p); interiorAdded++; }
	}
	if (interiorAdded < Math.min(64, opaqueCount >> 2)) {
		for (let p = 0; p < total; p++) if (opaque[p] && isAA[p]) addPixelToBins(p);
	}
	const bins = [];
	for (const row of binsMap.values()) {
		const inv = 1 / row.count;
		const chroma = Math.hypot(row.A * inv, row.B * inv);
		const weight = (row.count ** 0.66) * (1 + 1.8 * chroma);
		bins.push({
			count: row.count, weight,
			L: row.L * inv, A: row.A * inv, B: row.B * inv,
			r: row.r * inv, g: row.g * inv, b: row.b * inv,
		});
	}
	bins.sort((a, b) => b.count - a.count);

	const targetK = requestedColors === 'auto' ? detailCfg.maxAutoColors : requestedColors;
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
			if (requestedColors === 'auto' && centroids.length >= 2 && Math.sqrt(worstRaw) < detailCfg.mergeDe * 0.95) break;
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

	const mergeThresh = requestedColors === 'auto' ? detailCfg.mergeDe : 0.008;
	for (let i = 0; i < centroids.length; i++) {
		for (let j = centroids.length - 1; j > i; j--) {
			const d = Math.hypot(centroids[i].L - centroids[j].L, centroids[i].A - centroids[j].A, centroids[i].B - centroids[j].B);
			if (d < mergeThresh && centroids.length > 2) centroids.splice(j, 1);
		}
	}
	const K = centroids.length;
	const labels = new Int16Array(total).fill(-1);
	for (let p = 0; p < total; p++) {
		if (!opaque[p]) continue;
		let best = 0, bestD = Infinity;
		const pL = fL[p], pA = fA[p], pB = fB[p];
		for (let c = 0; c < K; c++) {
			const dL = pL - centroids[c].L, dA = pA - centroids[c].A, dB = pB - centroids[c].B;
			const d = dL * dL + dA * dA + dB * dB;
			if (d < bestD) { bestD = d; best = c; }
		}
		labels[p] = best;
	}

	if (K > 2) {
		const nextLabels = new Int16Array(labels);
		for (let y = 1; y < h - 1; y++) {
			for (let x = 1; x < w - 1; x++) {
				const p = y * w + x;
				if (!isAA[p]) continue;
				let candA = -1, candB = -1, bestDA = Infinity, bestDB = Infinity;
				for (let dy = -1; dy <= 1; dy++) {
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const q = (y + dy) * w + (x + dx);
						if (!opaque[q] || isAA[q]) continue;
						const lb = labels[q];
						const dR = linR[p] - centroids[lb].r, dG = linG[p] - centroids[lb].g, dBl = linB[p] - centroids[lb].b;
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

	report(0.40);

	let compId = new Int32Array(total).fill(-1);
	const comps = [];
	const stack = new Int32Array(total);
	for (let start = 0; start < total; start++) {
		if (labels[start] < 0 || compId[start] >= 0) continue;
		const id = comps.length, lb = labels[start];
		let sp = 0, count = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
		compId[start] = id; stack[sp++] = start;
		while (sp > 0) {
			const p = stack[--sp], x = p % w, y = (p - x) / w;
			count++;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
			if (x > 0 && compId[p - 1] < 0 && labels[p - 1] === lb) { compId[p - 1] = id; stack[sp++] = p - 1; }
			if (x + 1 < w && compId[p + 1] < 0 && labels[p + 1] === lb) { compId[p + 1] = id; stack[sp++] = p + 1; }
			if (y > 0 && compId[p - w] < 0 && labels[p - w] === lb) { compId[p - w] = id; stack[sp++] = p - w; }
			if (y + 1 < h && compId[p + w] < 0 && labels[p + w] === lb) { compId[p + w] = id; stack[sp++] = p + w; }
		}
		comps.push({id, label: lb, count, x0, y0, x1: x1 + 1, y1: y1 + 1});
	}

	if (detailCfg.speck > 1) {
		const smallIds = comps.filter(c => c.count < detailCfg.speck).sort((a, b) => a.count - b.count);
		if (smallIds.length) {
			const membersByComp = new Map(smallIds.map(c => [c.id, []]));
			for (let p = 0; p < total; p++) {
				const arr = membersByComp.get(compId[p]);
				if (arr) arr.push(p);
			}
			for (const c of smallIds) {
				const pixels = membersByComp.get(c.id);
				const nbrCounts = new Map();
				for (const p of pixels) {
					const x = p % w, y = (p - x) / w;
					for (const q of [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, y > 0 ? p - w : -1, y + 1 < h ? p + w : -1]) {
						if (q >= 0 && compId[q] !== c.id && labels[q] >= 0) nbrCounts.set(labels[q], (nbrCounts.get(labels[q]) || 0) + 1);
					}
				}
				if (!nbrCounts.size) continue;
				let bestLb = -1, bestCnt = 0;
				for (const [lb, cnt] of nbrCounts) if (cnt > bestCnt) { bestCnt = cnt; bestLb = lb; }
				if (bestLb < 0) continue;
				const contrast = Math.hypot(
					centroids[c.label].L - centroids[bestLb].L,
					centroids[c.label].A - centroids[bestLb].A,
					centroids[c.label].B - centroids[bestLb].B,
				);
				if (detailName === 'high' && c.count >= 2 && contrast > 0.16) continue;
				for (const p of pixels) labels[p] = bestLb;
			}
		}
	}

	compId = new Int32Array(total).fill(-1);
	comps.length = 0;
	for (let start = 0; start < total; start++) {
		if (labels[start] < 0 || compId[start] >= 0) continue;
		const id = comps.length, lb = labels[start], pixels = [];
		let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, borderTouches = 0;
		compId[start] = id; stack[sp++] = start;
		while (sp > 0) {
			const p = stack[--sp], x = p % w, y = (p - x) / w;
			pixels.push(p);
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
		comps.push({id, label: lb, pixels, count: pixels.length, x0, y0, x1: x1 + 1, y1: y1 + 1, borderTouches});
	}

	report(0.55);

	const ufParent = Int32Array.from({length: comps.length}, (_, i) => i);
	const ufFind = a => { while (ufParent[a] !== a) { ufParent[a] = ufParent[ufParent[a]]; a = ufParent[a]; } return a; };
	const edgeMap = new Map();
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const p = y * w + x, ca = compId[p];
			if (ca < 0) continue;
			if (x + 1 < w) {
				const cb = compId[p + 1];
				if (cb >= 0 && ca !== cb) {
					const lo = Math.min(ca, cb), hi = Math.max(ca, cb), key = lo * comps.length + hi;
					let rec = edgeMap.get(key);
					if (!rec) { rec = {a: lo, b: hi, len: 0, stepSum: 0}; edgeMap.set(key, rec); }
					rec.len++;
					rec.stepSum += Math.hypot(labL[p] - labL[p + 1], labA[p] - labA[p + 1], labB[p] - labB[p + 1]);
				}
			}
			if (y + 1 < h) {
				const cb = compId[p + w];
				if (cb >= 0 && ca !== cb) {
					const lo = Math.min(ca, cb), hi = Math.max(ca, cb), key = lo * comps.length + hi;
					let rec = edgeMap.get(key);
					if (!rec) { rec = {a: lo, b: hi, len: 0, stepSum: 0}; edgeMap.set(key, rec); }
					rec.len++;
					rec.stepSum += Math.hypot(labL[p] - labL[p + w], labA[p] - labA[p + w], labB[p] - labB[p + w]);
				}
			}
		}
	}
	for (const rec of edgeMap.values()) {
		if (rec.len >= 6 && (rec.stepSum / rec.len) < 0.022 && comps[rec.a].count >= 20 && comps[rec.b].count >= 20) {
			const ra = ufFind(rec.a), rb = ufFind(rec.b);
			if (ra !== rb) ufParent[rb] = ra;
		}
	}

	function evalMultiStopRamp(samplePts, totVar, coordFn) {
		const NUM_STOPS = 5;
		let tMin = Infinity, tMax = -Infinity;
		for (const s of samplePts) {
			const t = coordFn(s.x, s.y);
			s.t = t;
			if (t < tMin) tMin = t;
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
		if (n < detailCfg.minGradArea) return null;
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

		let bestFn = null, bestR2 = 0.80;
		for (const [ux, uy] of dirs) {
			const fit = evalMultiStopRamp(samplePts, totVar, (x, y) => x * ux + y * uy);
			if (fit && fit.r2 > bestR2 && fit.rmse <= 0.028) {
				bestR2 = fit.r2;
				const mProj = mX * ux + mY * uy;
				const xStart = mX + (fit.tMin - mProj) * ux, yStart = mY + (fit.tMin - mProj) * uy;
				const xEnd = mX + (fit.tMax - mProj) * ux, yEnd = mY + (fit.tMax - mProj) * uy;
				const stops = fit.stops;
				bestFn = gid => `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${fmt(xStart)}" y1="${fmt(yStart)}" x2="${fmt(xEnd)}" y2="${fmt(yEnd)}">${stops}</linearGradient>`;
			}
		}

		for (const [cx, cy] of [[(x0 + x1) * 0.5, (y0 + y1) * 0.5], [peakP % w, (peakP / w) | 0]]) {
			const fit = evalMultiStopRamp(samplePts, totVar, (x, y) => Math.hypot(x - cx, y - cy));
			if (fit && fit.r2 > bestR2 + 0.03 && fit.rmse <= 0.026) {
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
			const mergedPixels = [];
			let x0 = w, y0 = h, x1 = 0, y1 = 0, borderTouches = 0;
			for (const c of memberComps) {
				for (const p of c.pixels) mergedPixels.push(p);
				if (c.x0 < x0) x0 = c.x0;
				if (c.y0 < y0) y0 = c.y0;
				if (c.x1 > x1) x1 = c.x1;
				if (c.y1 > y1) y1 = c.y1;
				borderTouches += c.borderTouches;
			}
			const gradFn = fitRegionGradient(mergedPixels, x0, y0, x1, y1);
			if (gradFn) {
				const rid = regions.length;
				for (const p of mergedPixels) regionOfPixel[p] = rid;
				regions.push({id: rid, pixels: mergedPixels, count: mergedPixels.length, x0, y0, x1, y1, borderTouches, gradFn});
				continue;
			}
		}
		for (const c of memberComps) {
			const rid = regions.length;
			for (const p of c.pixels) regionOfPixel[p] = rid;
			const gradFn = c.count >= detailCfg.minGradArea * 2 ? fitRegionGradient(c.pixels, c.x0, c.y0, c.x1, c.y1) : null;
			regions.push({id: rid, pixels: c.pixels, count: c.count, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, borderTouches: c.borderTouches, gradFn});
		}
	}

	for (const reg of regions) {
		let sr = 0, sg = 0, sb = 0, cnt = 0;
		for (const p of reg.pixels) {
			if (!isAA[p]) { sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
		}
		if (!cnt) {
			for (const p of reg.pixels) { sr += linR[p]; sg += linG[p]; sb += linB[p]; cnt++; }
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

	const stampBuf = new Int32Array(total).fill(-1);
	let stampCounter = 0;
	const maxPadded = (w + 2) * (h + 2);
	const fieldScratch = new Float32Array(maxPadded);
	const refinedScratch = new Float32Array(maxPadded);
	const extScratch = new Int32Array(total);
	const pocketScratch = new Int32Array(total);
	const qStackScratch = new Int32Array(total);
	const pocketIdxScratch = new Int32Array(total);

	function traceSingleRegion(reg, rankFloor) {
		const bx0 = Math.max(0, reg.x0 - 1), by0 = Math.max(0, reg.y0 - 1);
		const bx1 = Math.min(w, reg.x1 + 1), by1 = Math.min(h, reg.y1 + 1);
		const bw = bx1 - bx0, bh = by1 - by0;
		const W = bw + 2, H = bh + 2, areaPadded = W * H, boxArea = bw * bh;
		const field = fieldScratch.subarray(0, areaPadded);
		field.fill(0);
		const myStamp = ++stampCounter;

		for (const p of reg.pixels) {
			stampBuf[p] = myStamp;
			const lx = (p % w) - bx0 + 1, ly = ((p / w) | 0) - by0 + 1;
			field[ly * W + lx] = 1;
		}

		if (bw >= 6 && bh >= 6) {
			const ext = extScratch, qStack = qStackScratch;
			let qsp = 0;
			const seedExt = (lx, ly) => {
				const gp = (by0 + ly) * w + (bx0 + lx);
				if (stampBuf[gp] === myStamp) return;
				const idx = ly * bw + lx;
				if (ext[idx] !== myStamp) { ext[idx] = myStamp; qStack[qsp++] = idx; }
			};
			for (let x = 0; x < bw; x++) { seedExt(x, 0); seedExt(x, bh - 1); }
			for (let y = 1; y < bh - 1; y++) { seedExt(0, y); seedExt(bw - 1, y); }
			while (qsp > 0) {
				const idx = qStack[--qsp], lx = idx % bw, ly = (idx - lx) / bw;
				if (lx > 0 && ext[idx - 1] !== myStamp && stampBuf[(by0 + ly) * w + (bx0 + lx - 1)] !== myStamp) { ext[idx - 1] = myStamp; qStack[qsp++] = idx - 1; }
				if (lx + 1 < bw && ext[idx + 1] !== myStamp && stampBuf[(by0 + ly) * w + (bx0 + lx + 1)] !== myStamp) { ext[idx + 1] = myStamp; qStack[qsp++] = idx + 1; }
				if (ly > 0 && ext[idx - bw] !== myStamp && stampBuf[(by0 + ly - 1) * w + (bx0 + lx)] !== myStamp) { ext[idx - bw] = myStamp; qStack[qsp++] = idx - bw; }
				if (ly + 1 < bh && ext[idx + bw] !== myStamp && stampBuf[(by0 + ly + 1) * w + (bx0 + lx)] !== myStamp) { ext[idx + bw] = myStamp; qStack[qsp++] = idx + bw; }
			}
			const pocketSeen = pocketScratch;
			for (let start = 0; start < boxArea; start++) {
				if (ext[start] === myStamp || pocketSeen[start] === myStamp) continue;
				const sLx = start % bw, sLy = (start - sLx) / bw;
				if (field[(sLy + 1) * W + (sLx + 1)] >= 0.5) { pocketSeen[start] = myStamp; continue; }
				let psp = 0, pocketLen = 0, allHigher = true;
				pocketSeen[start] = myStamp; qStack[psp++] = start;
				while (psp > 0) {
					const idx = qStack[--psp], lx = idx % bw, ly = (idx - lx) / bw;
					pocketIdxScratch[pocketLen++] = idx;
					const gp = (by0 + ly) * w + (bx0 + lx), rid = regionOfPixel[gp];
					if (rid < 0 || orderRank[rid] <= rankFloor) allHigher = false;
					if (lx > 0 && ext[idx - 1] !== myStamp && pocketSeen[idx - 1] !== myStamp && field[(ly + 1) * W + lx] < 0.5) { pocketSeen[idx - 1] = myStamp; qStack[psp++] = idx - 1; }
					if (lx + 1 < bw && ext[idx + 1] !== myStamp && pocketSeen[idx + 1] !== myStamp && field[(ly + 1) * W + lx + 2] < 0.5) { pocketSeen[idx + 1] = myStamp; qStack[psp++] = idx + 1; }
					if (ly > 0 && ext[idx - bw] !== myStamp && pocketSeen[idx - bw] !== myStamp && field[ly * W + lx + 1] < 0.5) { pocketSeen[idx - bw] = myStamp; qStack[psp++] = idx - bw; }
					if (ly + 1 < bh && ext[idx + bw] !== myStamp && pocketSeen[idx + bw] !== myStamp && field[(ly + 2) * W + lx + 1] < 0.5) { pocketSeen[idx + bw] = myStamp; qStack[psp++] = idx + bw; }
				}
				if (allHigher) {
					for (let pi = 0; pi < pocketLen; pi++) {
						const idx = pocketIdxScratch[pi], lx = idx % bw, ly = (idx - lx) / bw;
						field[(ly + 1) * W + (lx + 1)] = 1;
					}
				}
			}
		}

		const cr = reg.r, cg = reg.g, cb = reg.b;
		const refined = refinedScratch.subarray(0, areaPadded);
		refined.set(field);
		for (let ly = 0; ly < bh; ly++) {
			const gy = by0 + ly;
			for (let lx = 0; lx < bw; lx++) {
				const gx = bx0 + lx, gp = gy * w + gx;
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
						refined[fIdx] = 0.82;
					} else if (myRid >= 0 && isAA[gp]) {
						const er = regions[myRid].r, eg = regions[myRid].g, eb = regions[myRid].b;
						const vx = cr - er, vy = cg - eg, vz = cb - eb, v2 = vx * vx + vy * vy + vz * vz;
						if (v2 > 1e-4) {
							const alpha = ((linR[gp] - er) * vx + (linG[gp] - eg) * vy + (linB[gp] - eb) * vz) / v2;
							refined[fIdx] = Math.max(0.02, Math.min(0.49, alpha));
						}
					}
				} else if (inside && touchesOther && !higherNeighbor && extRid >= 0 && isAA[gp]) {
					const er = regions[extRid].r, eg = regions[extRid].g, eb = regions[extRid].b;
					const vx = cr - er, vy = cg - eg, vz = cb - eb, v2 = vx * vx + vy * vy + vz * vz;
					if (v2 > 1e-4) {
						const alpha = ((linR[gp] - er) * vx + (linG[gp] - eg) * vy + (linB[gp] - eb) * vz) / v2;
						refined[fIdx] = Math.max(0.51, Math.min(0.98, alpha));
					}
				}
			}
		}

		const rings = extractContours(refined, bw, bh, bx0, by0, 0.5);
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
			const fitted = fitRingCurves(rings[0], detailCfg.tolerance);
			const prim = recognizePrimitive(fitted.ring, fitted.corners);
			return {prim, subpaths: fitted.curves.length ? [fitted.curves] : [], bbox: [minX, minY, maxX, maxY]};
		}
		const subpaths = [];
		for (const ring of rings) {
			const fitted = fitRingCurves(ring, detailCfg.tolerance);
			if (fitted.curves.length) subpaths.push(fitted.curves);
		}
		return subpaths.length ? {prim: null, subpaths, bbox: [minX, minY, maxX, maxY]} : null;
	}

	const groupSmall = ordered.length > 96;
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

		if (groupSmall && !reg.gradFn && !traced.prim && (reg.x1 - reg.x0) * (reg.y1 - reg.y0) < 144) {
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
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" data-rapier-traced="1">${defsMarkup}${svgElements.join('')}</svg>`;
	return {svg, shapes: drawShapes, width: w, height: h, stats: {colors: K, shapes: svgElements.length, gradients: defs.length, mode: 'color', ...(modeKind && {kind: modeKind, size: modeSize})}};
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
