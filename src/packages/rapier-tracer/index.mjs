// SPDX-License-Identifier: MIT

export const TRACE_MODES = Object.freeze([
	'high', 'medium', 'low', 'fine', 'finest',
	'auto', 'auto:small',
	'photo', 'photo:small',
	'logo', 'logo:small',
	'text', 'text:small',
	'ink', 'ink:small',
	'sketch', 'sketch:small',
]);
export const TRACE_DETAILS = Object.freeze(['low', 'medium', 'high', 'fine', 'finest']);

function makeTracer() {
	let GRID = 10;
	const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;

	const CU = 0.8, CV = 0.55, CO = 0.8;
	function planes(src, w, h) {
		const n = w * h, L = new Float32Array(n), U = new Float32Array(n), V = new Float32Array(n), O = new Float32Array(n);
		for (let p = 0, o = 0; p < n; p++, o += 4) {
			const a = src[o + 3] / 65025, r = src[o] * a, g = src[o + 1] * a, b = src[o + 2] * a, l = 0.299 * r + 0.587 * g + 0.114 * b;
			L[p] = l; U[p] = (r - l) * CU; V[p] = (b - l) * CV; O[p] = a * 255 * CO;
		}
		return {L, U, V, O, w, h};
	}
	function plainLetters(src, w, h) {
		const wide = o => Math.max(src[o], src[o + 1], src[o + 2]) - Math.min(src[o], src[o + 1], src[o + 2]) > 24;
		const rim = (p, s) => {
			const o = p * 4, a = (p - s) * 4, b = (p + s) * 4, up = src[o] < src[o + 2] ? 1 : -1;
			return wide(o) && (src[o + 1] - src[o]) * up >= -6 && (src[o + 2] - src[o + 1]) * up >= -6 && (src[o] - src[a + 2]) * up >= -6 && (src[b] - src[o + 2]) * up >= -6 && Math.abs(src[b + 1] - src[a + 1]) > 40;
		};
		let along = 0, down = 0, all = 0;
		const found = [];
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; if (!wide(p * 4)) continue; all++; if (rim(p, 1)) { along++; found.push(p); } if (rim(p, w)) down++; }
		if (along < 60 || along < 4 * down || along < all * 0.2) return src;
		const out = src.slice();
		for (const p of found) for (let c = 0, v = (src[p * 4] + src[p * 4 + 1] + src[p * 4 + 2]) / 3; c < 3; c++) out[p * 4 + c] = v;
		return out;
	}
	const hex2 = v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');
	function colorOf(c) {
		const o = clamp(c[3] / CO, 0, 1), k = o > 0.004 ? 1 / o : 0, l = c[0] * k, r = l + c[1] * k / CU, b = l + c[2] * k / CV, g = (l - 0.299 * r - 0.114 * b) / 0.587;
		return {hex: '#' + hex2(r) + hex2(g) + hex2(b), opacity: o > 0.985 ? 1 : Math.round(o * 100) / 100};
	}

	function grainOf(pic, step) {
		const {L, U, V, O, w, h} = pic, bins = new Int32Array(1024), v = step * w;
		let all = 0;
		for (let y = step; y < h - step; y += 2) for (let x = step + (y >> 1 & 1); x < w - step; x += 2) {
			const p = y * w + x, a = p - step, b = p + step, c = p - v, d = p + v;
			if (!O[p] || !O[a] || !O[b] || !O[c] || !O[d]) continue;
			const l = L[p] - (L[a] + L[b] + L[c] + L[d]) / 4, u = U[p] - (U[a] + U[b] + U[c] + U[d]) / 4, q = V[p] - (V[a] + V[b] + V[c] + V[d]) / 4;
			bins[Math.min(1023, Math.sqrt(l * l + u * u + q * q) * 2048 | 0)]++; all++;
		}
		let k = 0, seen = 0;
		while (k < 1024 && seen + bins[k] < all * 0.4) seen += bins[k++];
		return k / 2048 * 0.9;
	}

	function grounds(pic, near, least) {
		const {L, U, V, O, w, h} = pic, n = w * h, up = new Int32Array(n), size = new Int32Array(n).fill(1), out = new Uint8Array(n);
		for (let p = 0; p < n; p++) up[p] = p;
		const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
		const same = (p, q) => Math.abs(L[p] - L[q]) < near && Math.abs(U[p] - U[q]) < near && Math.abs(V[p] - V[q]) < near && Math.abs(O[p] - O[q]) < near;
		const link = (p, q) => { const a = find(p), b = find(q); if (a !== b) { up[b] = a; size[a] += size[b]; } };
		for (let p = 0; p < n; p++) { if (p % w && same(p, p - 1)) link(p, p - 1); if (p >= w && same(p, p - w)) link(p, p - w); }
		const spread = () => {
			const list = [];
			for (let p = 0; p < n; p++) if (out[p]) list.push(p);
			for (let i = 0; i < list.length; i++) {
				const p = list[i], x = p % w, y = (p - x) / w;
				if (x > 1 && y > 1 && x < w - 2 && y < h - 2 && out[p - 2] && out[p + 2] && out[p - 2 * w] && out[p + 2 * w]) continue;
				for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) { const q = v * w + u; if (!out[q] && same(p, q)) { out[q] = 1; list.push(q); } }
			}
			return out;
		};
		if (!least) { for (let p = 0; p < n; p++) out[p] = size[find(p)] >= 24 ? 1 : 0; return out; }
		let most = 0, rim = 0;
		for (let p = 0; p < n; p++) if (size[find(p)] > size[find(most)]) most = find(p);
		most = find(most);
		for (let x = 0; x < w; x++) rim += (find(x) === most) + (find(n - 1 - x) === most);
		if (size[most] > n * 0.5 && rim > w) for (let p = 0; p < n; p++) out[p] = size[find(p)] >= least ? 1 : 0;
		return spread();
	}
	function inks(pic, kind, way, pure, cfg, ground) {
		const {L, U, V, O, w, h} = pic, n = w * h, from = new Int32Array(n), thin = [];
		const apart = (p, q) => (L[p] - L[q]) ** 2 + (U[p] - U[q]) ** 2 + (V[p] - V[q]) ** 2 + (O[p] - O[q]) ** 2;
		for (let p = 0; p < n; p++) {
			from[p] = -1;
			if (!kind[p]) continue;
			const a = p - way[p], b = p + way[p], far = ground[a] && ground[b] && kind[p] === MIX ? -1 : ground[a] ? a : ground[b] ? b : -1;
			if (far >= 0) { from[p] = far; if (kind[p] === RIDGE || !(ground[a] && ground[b])) thin.push(p); }
			else if (kind[p] === RIDGE) from[p] = apart(p, a) > apart(p, b) ? a : b;

		}
		const ink = new Int32Array(n), known = Uint8Array.from(ground);
		for (let p = 0; p < n; p++) ink[p] = p;
		const along = (p, q) => {
			const f = from[p], kl = L[p] - L[f], ku = U[p] - U[f], kv = V[p] - V[f], ko = O[p] - O[f], kk = kl * kl + ku * ku + kv * kv + ko * ko, ql = L[q] - L[f], qu = U[q] - U[f], qv = V[q] - V[f], qo = O[q] - O[f], t = (ql * kl + qu * ku + qv * kv + qo * ko) / (kk || 1);
			return (ql - t * kl) ** 2 + (qu - t * ku) ** 2 + (qv - t * kv) ** 2 + (qo - t * ko) ** 2 < 0.02 * t * t * kk ? t : 0;
		};
		const near = [-w - 1, -w, 1 - w, -1, 1, w - 1, w, w + 1], strength = new Float32Array(n).fill(1);
		const waits = new Uint8Array(n), isThin = new Uint8Array(n);
		for (const p of thin) waits[p] = isThin[p] = 1;
		for (let i = 0; i < thin.length && i < 40 * n; i++) {
			const p = thin[i], x = p % w;
			let moved = false;
			waits[p] = 0;
			for (const d of near) {
				const q = p + d;
				if (q < 0 || q >= n || Math.abs(q % w - x) > 1 || ink[q] === ink[p] || (kind[q] === MIX && ink[q] === q)) continue;
				const t = along(p, ink[q]);
				if (t > strength[p] * 1.01 && t < cfg.borrow) { strength[p] = t; ink[p] = ink[q]; moved = true; }
			}
			if (moved) for (const d of near) { const q = p + d; if (q >= 0 && q < n && isThin[q] && !waits[q]) { waits[q] = 1; thin.push(q); } }
		}
		for (let p = 0; p < n; p++) {
			if (kind[p] !== RIDGE) continue;
			if (!ground[from[p]]) {
				const x = p % w, y = (p - x) / w;
				let best = 1, second = 1, b1 = p, b2 = p;
				for (let ny = Math.max(0, y - 3); ny <= Math.min(h - 1, y + 3); ny++) for (let nx = Math.max(0, x - 3); nx <= Math.min(w - 1, x + 3); nx++) {
					const q = ny * w + nx;
					if (kind[q] === MIX) continue;
					const t = along(p, q);
					if (t > second && t < (ground[q] ? 6 : cfg.stretch)) { if (t > best) { second = best; b2 = b1; best = t; b1 = q; } else { second = t; b2 = q; } }
				}
				ink[p] = second < 0.94 * best ? b2 : b1;
			}
			for (const k of ['L', 'U', 'V', 'O']) pure[k][p] = pic[k][ink[p]];
			if (ground[from[p]] && ink[p] !== p) known[p] = known[ink[p]] = 1;
		}
		return known;
	}

	function leftovers(pic, kind, pure, sure, cfg) {
		const {L, U, V, O, w, h} = pic, {L: PL, U: PU, V: PV, O: PO} = pure, n = w * h, rest = [], tell = cfg.edge ** 2;
		for (let p = 0; p < n; p++) if (!sure[p] && kind[p] !== MIX) rest.push(p);
		const CL = new Float64Array(8), CC = new Float64Array(8), CV2 = new Float64Array(8), CA = new Float64Array(8);
		for (const p of rest) {
			const x = p % w, y = (p - x) / w;
			let m = 0;
			for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) {
				const q = v * w + u;
				if (!sure[q] || m === 8) continue;
				let known = false;
				for (let i = 0; i < m && !known; i++) known = (PL[q] - CL[i]) ** 2 + (PU[q] - CC[i]) ** 2 + (PV[q] - CV2[i]) ** 2 + (PO[q] - CA[i]) ** 2 < tell;
				if (!known) { CL[m] = PL[q]; CC[m] = PU[q]; CV2[m] = PV[q]; CA[m++] = PO[q]; }
			}
			let most = tell * 4, side = -1;
			for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
				const a = CL[j] - CL[i], b = CC[j] - CC[i], c = CV2[j] - CV2[i], d = CA[j] - CA[i], dd = a * a + b * b + c * c + d * d;
				if (dd <= most) continue;
				const e = L[p] - CL[i], f = U[p] - CC[i], g = V[p] - CV2[i], o = O[p] - CA[i], t = (e * a + f * b + g * c + o * d) / dd;
				if (t < 0.01 || t > 0.99 || (e - t * a) ** 2 + (f - t * b) ** 2 + (g - t * c) ** 2 + (o - t * d) ** 2 > 0.004 * dd) continue;
				most = dd; side = t < 0.5 ? i : j;
			}
			if (side >= 0) { kind[p] = RIDGE; PL[p] = CL[side]; PU[p] = CC[side]; PV[p] = CV2[side]; PO[p] = CA[side]; }
		}
	}

	function letters(pic, kind, way, pure, ground, cfg) {
		const P = [pic.L, pic.U, pic.V, pic.O], Q = [pure.L, pure.U, pure.V, pure.O], {w, h} = pic, n = w * h, near = [-w - 1, -w, 1 - w, -1, 1, w - 1, w, w + 1], of = new Uint8Array(n), found = [], G = [0, 0, 0, 0], K = [0, 0, 0, 0];
		const off = (p, C) => P.reduce((s, v, c) => s + (v[p] - C[c]) ** 2, 0);
		for (let p = 0; p < n; p++) {
			if (ground[p] || of[p]) continue;
			const list = [p], beside = [];
			let rim = false;
			of[p] = 1;
			for (let i = 0; i < list.length; i++) {
				const q = list[i], x = q % w;
				if (!x || x === w - 1 || q < w || q >= n - w) { rim = true; continue; }
				for (const d of near) { const e = q + d; if (ground[e]) beside.push(e); else if (!of[e]) { of[e] = 1; list.push(e); } }
			}
			if (rim || list.length > cfg.letter || !beside.length) continue;
			for (let c = 0; c < 4; c++) G[c] = beside.reduce((s, q) => s + P[c][q], 0) / beside.length;
			if (beside.some(q => off(q, G) > 6e-5)) continue;
			const far = list.map(q => [off(q, G), q]).sort((a, b) => b[0] - a[0]), ink = far[Math.min(far.length / 20 | 0, 3)][1], C = P.map(v => v[ink]);
			const kk = C.reduce((s, v, c) => s + (K[c] = v - G[c]) ** 2, 0);
			if (kk < cfg.edge ** 2) continue;
			const share = new Map(list.map(q => [q, P.reduce((s, v, c) => s + (v[q] - G[c]) * K[c], 0) / kk]));
			if (list.some(q => { const t = share.get(q); return P.reduce((s, v, c) => s + (v[q] - G[c] - t * K[c]) ** 2, 0) > 0.012 * kk; })) continue;
			if (list.filter(q => { const t = share.get(q); return t > 0.15 && t < 0.85 && [-1, 1, -w, w].every(d => Math.abs((share.get(q + d) || 0) - t) < 0.2); }).length > list.length * 0.04) continue;
			const a = {list, share, G: G.slice(), C, first: C, kk, x0: w, y0: h, x1: 0, y1: 0};
			for (const q of list) { const x = q % w, y = (q - x) / w; a.x0 = Math.min(a.x0, x); a.x1 = Math.max(a.x1, x); a.y0 = Math.min(a.y0, y); a.y1 = Math.max(a.y1, y); }
			for (const q of list) of[q] = 2;
			found.push(a);
		}
		const beside = found.map(a => found.filter(b => b !== a && b.list.length >= 16 && b.x0 < a.x1 + 6 && a.x0 < b.x1 + 6 && b.y0 < a.y1 + 6 && a.y0 < b.y1 + 6));
		for (let round = 0; round < 4; round++) found.forEach((a, i) => {
			let b = a, k = 1;
			for (const o of beside[i]) {
				if (o.kk <= b.kk * 1.0001) continue;
				const t = a.C.reduce((s, v, c) => s + (v - a.G[c]) * (o.C[c] - o.G[c]), 0) / o.kk;
				if (t > (a.list.length < 16 ? 0.35 : 0.8) && a.C.reduce((s, v, c) => s + (v - a.G[c] - t * (o.C[c] - o.G[c])) ** 2, 0) < 0.012 * o.kk) { b = o; k = t; }
			}
			if (b === a) return;
			a.C = b.C; a.kk = b.kk;
			for (const [q, v] of a.share) a.share.set(q, v * k);
		});
		for (const a of found) {
			if (a.C === a.first && a.list.every(q => kind[q] === MIX || ground[q] || Q.reduce((s, v, c) => s + (v[q] - a.C[c]) ** 2, 0) < 0.02 * a.kk || Q.reduce((s, v, c) => s + (v[q] - a.G[c]) ** 2, 0) < 0.02 * a.kk)) { for (const q of a.list) of[q] = 1; continue; }
			for (const q of a.list) if (kind[q] !== MIX) { const t = a.share.get(q), over = kind[q] === RIDGE && t >= (a.share.get(q - way[q]) || 0) && t >= (a.share.get(q + way[q]) || 0), to = over || t > 0.5 ? a.C : a.G; kind[q] = RIDGE; for (let c = 0; c < 4; c++) Q[c][q] = to[c]; }
		}
		return of;
	}

	const MIX = 1, RIDGE = 2;
	function edges(pic, cfg) {
		const {L, U, V, O, w, h} = pic, n = w * h, kind = new Uint8Array(n), way = new Int32Array(n), steps = [1, w, w + 1, w - 1], least = Math.max(cfg.edge, 6 * cfg.grain) ** 2, rough = Math.max(cfg.rough, 6 * cfg.grain) ** 2, ground = grounds(pic, cfg.even), even = ground.reduce((t, g) => t + g, 0) / n;
		let paper = null;
		if (even < 0.3 && cfg.sheet) { paper = grounds(pic, Math.max(cfg.even, cfg.sheet * cfg.grain), cfg.patch); for (let p = 0; p < n; p++) ground[p] |= paper[p]; }
		const onGround = p => ground[p] === 1;
		const pure = {L: L.slice(), U: U.slice(), V: V.slice(), O: O.slice()};
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const p = y * w + x, sideways = y === 0 || y === h - 1, upright = x === 0 || x === w - 1;
			if (sideways && upright) continue;
			let most = least, dir = 0, ridge = 0, rdir = 0;
			if (ground[p] && !sideways && !upright && ground[p - 1] && ground[p + 1] && ground[p - w] && ground[p + w] && L[p - 1] === L[p + 1] && L[p - w] === L[p + w] && L[p] === L[p - w]) continue;
			for (let k = 0; k < 4; k++) {
				if ((sideways && k) || (upright && k !== 1)) continue;
				const s = steps[k], a = p - s, b = p + s;
				const dl = L[b] - L[a], du = U[b] - U[a], dv = V[b] - V[a], dq = O[b] - O[a], d = (dl * dl + du * du + dv * dv + dq * dq) * (k > 1 ? 0.8 : 1);
				if (d > most) { most = d; dir = s; }
				const al = L[p] - L[a], au = U[p] - U[a], av = V[p] - V[a], ao = O[p] - O[a], bl = L[p] - L[b], bu = U[p] - U[b], bv = V[p] - V[b], bo = O[p] - O[b];
				const da = al * al + au * au + av * av + ao * ao, db = bl * bl + bu * bu + bv * bv + bo * bo, dot = al * bl + au * bu + av * bv + ao * bo, m = Math.min(da, db);
				if (dot > 0.6 * Math.sqrt(da * db) && m > ridge) { ridge = m; rdir = s; }
				else if (Math.max(da, db) > least && m < 0.12 * Math.max(da, db)) {
					const c = da < db ? a - s : b + s, cx = x + (da < db ? -2 : 2) * (k === 1 ? 0 : k === 3 ? -1 : 1);
					if (cx < 0 || cx >= w || c < 0 || c >= n) continue;
					const cl = L[p] - L[c], cu = U[p] - U[c], cv = V[p] - V[c], co = O[p] - O[c], dc = cl * cl + cu * cu + cv * cv + co * co, along = da < db ? cl * bl + cu * bu + cv * bv + co * bo : cl * al + cu * au + cv * av + co * ao, d2 = Math.min(dc, Math.max(da, db)) * 0.9;
					if (along > 0.6 * Math.sqrt(dc * Math.max(da, db)) && d2 > 0.3 * Math.max(da, db) && d2 > ridge) { ridge = d2; rdir = s; }
				}
			}
			const s = ridge > most * 0.12 ? rdir : dir, by = s && (onGround(p - s) || onGround(p + s) || (p - 2 * s >= 0 && onGround(p - 2 * s)) || (p + 2 * s < n && onGround(p + 2 * s)));
			if (!by && Math.max(most, ridge * 2) < rough) continue;
			if (ridge > least * 0.5 && ridge > most * 0.12) { kind[p] = RIDGE; way[p] = rdir; continue; }
			if (!dir) continue;
			const a = p - dir, b = p + dir, dl = L[b] - L[a], du = U[b] - U[a], dv = V[b] - V[a], dq = O[b] - O[a], dd = dl * dl + du * du + dv * dv + dq * dq;
			const on = q => ((L[q] - L[a]) * dl + (U[q] - U[a]) * du + (V[q] - V[a]) * dv + (O[q] - O[a]) * dq) / dd, t = on(p);
			if (t < 0.03 || t > 0.97) continue;
			const off = (L[p] - L[a] - t * dl) ** 2 + (U[p] - U[a] - t * du) ** 2 + (V[p] - V[a] - t * dv) ** 2 + (O[p] - O[a] - t * dq) ** 2;
			if (off > 0.03 * dd) continue;
			const x2 = dir === w ? 0 : dir === w - 1 ? -2 : 2, y2 = dir === 1 ? 0 : 2;
			const ina = x - x2 >= 0 && x - x2 < w && y - y2 >= 0, inb = x + x2 >= 0 && x + x2 < w && y + y2 < h;
			const ta = ina ? on(a - dir) : 0, tb = inb ? on(b + dir) : 1;
			if (Math.max(0, -ta) + Math.max(0, tb - 1) > cfg.ramp) continue;
			kind[p] = MIX; way[p] = dir;
		}
		const known = inks(pic, kind, way, pure, cfg, ground);
		const {L: PL, U: PU, V: PV, O: PO} = pure;
		leftovers(pic, kind, pure, known, cfg);
		const small = letters(pic, kind, way, pure, ground, cfg);
		const turn = Int32Array.from(way);
		for (let p = 0; p < n; p++) {
			if (kind[p] !== MIX) continue;
			const s = turn[p];
			let a = p - s, b = p + s;
			if (kind[a] === MIX && turn[a] === s) a -= s;
			if (kind[b] === MIX && turn[b] === s) b += s;
			const da = (L[p] - PL[a]) ** 2 + (U[p] - PU[a]) ** 2 + (V[p] - PV[a]) ** 2 + (O[p] - PO[a]) ** 2, db = (L[p] - PL[b]) ** 2 + (U[p] - PU[b]) ** 2 + (V[p] - PV[b]) ** 2 + (O[p] - PO[b]) ** 2;
			way[p] = da <= db ? p - s : p + s;
		}
		for (let p = 0; p < n; p++) if (kind[p] === MIX) { let q = way[p]; if (kind[q] === MIX) q = way[q]; if (kind[q] !== MIX) { PL[p] = PL[q]; PU[p] = PU[q]; PV[p] = PV[q]; PO[p] = PO[q]; } }
		return {kind, way, ...pure, even, paper, small};
	}

	function firstRegions(pic, mix, cfg) {
		const {w, h} = pic, {kind, way, L, U, V, O} = mix, n = w * h, up = new Int32Array(n), lab = new Int32Array(n), name = new Int32Array(n).fill(-1);
		for (let p = 0; p < n; p++) up[p] = p;
		const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
		const same = (p, q) => Math.abs(L[p] - L[q]) < 0.002 && Math.abs(U[p] - U[q]) < 0.002 && Math.abs(V[p] - V[q]) < 0.002 && Math.abs(O[p] - O[q]) < 0.002;
		for (let p = 0; p < n; p++) {
			if (kind[p] === MIX) { const a = find(p), b = find(way[p]); if (a !== b) up[a] = b; continue; }
			if (p % w && kind[p - 1] !== MIX && same(p, p - 1)) { const a = find(p), b = find(p - 1); if (a !== b) up[a] = b; }
			if (p >= w && kind[p - w] !== MIX && same(p, p - w)) { const a = find(p), b = find(p - w); if (a !== b) up[a] = b; }
		}
		if (mix.even < 0.3) {
			const most = cfg.limit * cfg.alike, d2 = (p, q) => (L[p] - L[q]) ** 2 + (U[p] - U[q]) ** 2 + (V[p] - V[q]) ** 2 + (O[p] - O[q]) ** 2, best = new Int32Array(n);
			for (let p = 0; p < n; p++) {
				const x = p % w;
				let q = -1, least = most;
				if (kind[p] !== MIX) for (const k of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w < n ? p + w : -1]) if (k >= 0 && kind[k] !== MIX) { const d = d2(p, k); if (d < least) { least = d; q = k; } }
				best[p] = q;
			}
			for (let p = 0; p < n; p++) if (best[p] >= 0) { const a = find(p), b = find(best[p]); if (a !== b) up[a] = b; }
		}
		let N = 0;
		for (let p = 0; p < n; p++) { const r = find(p); if (name[r] < 0) name[r] = N++; lab[p] = name[r]; }
		return {lab, N};
	}

	const STRAIGHT = 0.39, SLANTED = 0.28;
	function touching(lab, w, h, N) {
		const n = w * h;
		let m = 0;
		const each = f => {
			for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
				const r = lab[p];
				let q;
				if (x < w - 1 && (q = lab[p + 1]) !== r) f(r, q, STRAIGHT);
				if (p + w < n) {
					if ((q = lab[p + w]) !== r) f(r, q, STRAIGHT);
					if (x < w - 1 && (q = lab[p + w + 1]) !== r) f(r, q, SLANTED);
					if (x && (q = lab[p + w - 1]) !== r) f(r, q, SLANTED);
				}
			}
		};
		each(() => { m++; });
		const g = {N, m, a: new Int32Array(m), b: new Int32Array(m), len: new Float32Array(m)};
		m = 0;
		each((r, q, l) => { g.a[m] = r < q ? r : q; g.b[m] = r < q ? q : r; g.len[m++] = l; });
		return gather(g);
	}
	function gather(g, gain = null) {
		const {N, m, a, b, len} = g, start = new Int32Array(N + 1), from = new Int32Array(m), l2 = new Float32Array(m), g2 = gain && gain.slice(0, m);
		for (let i = 0; i < m; i++) start[a[i] + 1]++;
		for (let r = 0; r < N; r++) start[r + 1] += start[r];
		const at = start.slice(0, N);
		for (let i = 0; i < m; i++) { const k = at[a[i]]++; from[k] = b[i]; l2[k] = len[i]; if (gain) gain[k] = g2[i]; }
		const kept = gain && gain.slice(0, m);
		const seen = new Int32Array(N).fill(-1);
		let out = 0;
		for (let r = 0; r < N; r++) {
			const first = out;
			for (let i = start[r]; i < start[r + 1]; i++) {
				const q = from[i];
				if (seen[q] >= first) len[seen[q]] += l2[i]; else { seen[q] = out; if (gain) gain[out] = kept[i]; a[out] = r; b[out] = q; len[out++] = l2[i]; }
			}
		}
		g.m = out;
		return g;
	}

	function join(g, price, merge, cfg, from, to) {
		let {N} = g;
		const total = new Int32Array(N);
		for (let r = 0; r < N; r++) total[r] = r;
		const gain = new Float32Array(g.m), best = new Int32Array(N), least = new Float32Array(N), root = new Int32Array(N), place = new Int32Array(N), fresh = new Uint8Array(N).fill(1);
		for (let limit = from, still = 0; ;) {
			best.fill(-1, 0, N); least.fill(Infinity, 0, N);
			const {a, b, len} = g;
			for (let i = 0; i < g.m; i++) {
				const p = a[i], q = b[i];
				if (fresh[p] || fresh[q]) gain[i] = cfg.dust && Math.min(merge.size(p), merge.size(q)) < cfg.dust ? Math.min(price(p, q) * 1e-4, to) / (len[i] + cfg.own) : price(p, q) / (len[i] + cfg.own);
				const v = gain[i];
				if (v < least[p]) { least[p] = v; best[p] = i; }
				if (v < least[q]) { least[q] = v; best[q] = i; }
			}
			fresh.fill(0, 0, N);
			for (let r = 0; r < N; r++) root[r] = r;
			let joined = 0;
			const top = r => { while (root[r] !== r) r = root[r]; return r; };
			for (let r = 0; r < N; r++) {
				const i = best[r];
				if (i < 0 || gain[i] > limit) continue;
				const q = a[i] === r ? b[i] : a[i];
				if (best[q] === i ? r > q : merge.size(q) < 12 * merge.size(r) || merge.size(r) > 200) continue;
				const p = top(q), o = top(r);
				if (p === o) continue;
				merge(p, o); root[o] = p; fresh[p] = 1; joined++;
			}
			if (!joined || joined < N * cfg.few) { if (limit >= to && !joined) break; if (++still > 1 || !joined) { limit = Math.min(to, limit * cfg.rise); still = 0; } }
			if (!joined) continue;
			let k = 0;
			for (let r = 0; r < N; r++) if (root[r] !== r) root[r] = top(r);
			for (let r = 0; r < N; r++) if (root[r] === r) { if (k !== r) { merge.move(r, k); fresh[k] = fresh[r]; } place[r] = k++; }
			for (let r = 0; r < N; r++) root[r] = place[root[r]];
			for (let r = 0; r < total.length; r++) total[r] = root[total[r]];
			let m = 0;
			for (let i = 0; i < g.m; i++) {
				const p = root[a[i]], q = root[b[i]];
				if (p === q) continue;
				a[m] = p < q ? p : q; b[m] = p < q ? q : p; len[m] = len[i]; gain[m++] = gain[i];
			}
			g.N = N = k; g.m = m;
			gather(g, gain);
		}
		return total;
	}

	function sketchOf(pic, mix, cfg) {
		const {w, h} = pic, n = w * h, P = [pic.L, pic.U, pic.V, pic.O];
		if (!cfg.sketch || mix.even > 0.3 || n < 1e4) return null;
		for (let p = 0; p < n; p += 97) if (pic.O[p] < CO * 0.98) return null;
		const step = Math.max(1, Math.floor(Math.sqrt(n / 6000))), at = [], K = 6, row = (x, y) => { const u = 2 * x / w - 1, v = 2 * y / h - 1; return [1, u, v, u * u, u * v, v * v]; };
		for (let y = step >> 1; y < h; y += step) for (let x = step >> 1; x < w; x += step) at.push(y * w + x);
		const rows = at.map(p => row(p % w, p / w | 0));
		let fit = null, noise = 0.05;
		for (let pass = 0; pass < 14; pass++) {
			const A = Array.from({length: K}, () => new Float64Array(K + 3));
			at.forEach((p, i) => {
				const b = rows[i], e = fit ? pic.L[p] - b.reduce((s, v, k) => s + v * fit[k][0], 0) : 0, m = !fit ? 1 : e > 0 ? 1 / (1 + (e / (3 * noise)) ** 2) : 1 / (1 + (e / (1.2 * noise)) ** 4);
				for (let r = 0; r < K; r++) { for (let c = 0; c < K; c++) A[r][c] += m * b[r] * b[c]; for (let c = 0; c < 3; c++) A[r][K + c] += m * b[r] * P[c][p]; }
			});
			for (let k = 0; k < K; k++) { A[k][k] += 1e-6 * at.length; for (let r = 0; r < K; r++) if (r !== k) { const f = A[r][k] / A[k][k]; for (let c = k; c < K + 3; c++) A[r][c] -= f * A[k][c]; } }
			fit = A.map((r, k) => [0, 1, 2].map(c => r[K + c] / r[k]));
			const up = at.map((p, i) => pic.L[p] - rows[i].reduce((s, v, k) => s + v * fit[k][0], 0)).filter(e => e > 0).sort((a, b) => a - b);
			noise = Math.max(0.004, Math.min(noise, (up[up.length * 0.68 | 0] || 0) * 1.1));
		}
		const D = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) { const b = row(x, y); for (let c = 0; c < 3; c++) { let s = 0; for (let k = 0; k < K; k++) s += b[k] * fit[k][c]; D[c][p] = s - P[c][p]; } }
		let bare = 0, sum = [0, 0, 0];
		for (const p of at) { const d = D[0][p]; if (Math.abs(d) < 3 * noise) bare++; else if (d > 0) for (let c = 0; c < 3; c++) sum[c] += D[c][p]; }
		const l = Math.hypot(...sum) || 1, axis = sum.map(v => v / l);
		bare /= at.length;
		const G = 8, told = [], sums = [0, 0, 0], by = [[0, 0], [0, 0]];
		let flat = 0;
		for (let y = 0; y + G <= h; y += G) for (let x = 0; x + G <= w; x += G) {
			const m = [0, 0, 0];
			for (let v = y; v < y + G; v++) for (let u = x; u < x + G; u++) for (let c = 0; c < 3; c++) m[c] += D[c][v * w + u] / (G * G);
			const t = m[0];
			if (t < 1.5 * noise) continue;
			let rough = 0;
			for (let v = y; v < y + G; v++) for (let u = x; u < x + G; u++) rough += (D[0][v * w + u] - t) ** 2;
			if (rough < G * G * (0.4 * noise) ** 2) flat++;
			told.push(m); sums[0] += t * t; sums[1] += t ** 3; sums[2] += t ** 4;
			for (let c = 0; c < 2; c++) { by[c][0] += m[c + 1] * t; by[c][1] += m[c + 1] * t * t; }
		}
		const det = sums[0] * sums[2] - sums[1] ** 2 || 1, way = by.map(([a, b]) => [(a * sums[2] - b * sums[1]) / det, (b * sums[0] - a * sums[1]) / det]), own = told.map(([t, u, v]) => Math.hypot(u - way[0][0] * t - way[0][1] * t * t, v - way[1][0] * t - way[1][1] * t * t)).sort((a, b) => a - b), hue = own[own.length * 0.9 | 0] || 0;
		if (noise < 0.01 || noise > 0.045 || bare < cfg.sketchBare || hue > cfg.sketchHue || flat > told.length * 0.1) return null;
		const T = new Float32Array(n);
		for (let p = 0; p < n; p++) T[p] = D[0][p] * axis[0] + D[1][p] * axis[1] + D[2][p] * axis[2];
		const E = 12, gw = Math.ceil(w / E), gh = Math.ceil(h / E), most = 4 * noise;
		const patch = new Float32Array(gw * gh), say = new Float32Array(gw * gh), stain = new Float32Array(n);
		for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
			const v = [];
			for (let y = j * E; y < Math.min(h, j * E + E); y += 2) for (let x = i * E; x < Math.min(w, i * E + E); x++) v.push(T[y * w + x]);
			v.sort((a, b) => a - b);
			const at = q => v[v.length * q | 0], bare = at(0.4), q = j * gw + i;
			if (at(0.85) - at(0.15) < 3.5 * noise && bare < most && bare > -noise) { patch[q] = bare; say[q] = 1; }
		}
		for (let pass = 0; pass < 8; pass++) {
			const was = patch.slice(), had = say.slice();
			for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
				let s = 0, m = 0;
				for (let y = Math.max(0, j - 1); y <= Math.min(gh - 1, j + 1); y++) for (let x = Math.max(0, i - 1); x <= Math.min(gw - 1, i + 1); x++) { const k = (x === i ? 2 : 1) * (y === j ? 2 : 1) * had[y * gw + x]; s += k * was[y * gw + x]; m += k; }
				const q = j * gw + i;
				if (m && (pass < 1 || had[q] < 1)) { patch[q] = s / m; if (!had[q]) say[q] = 0.05; }
			}
		}
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
			const u = clamp((x + 0.5) / E - 0.5, 0, gw - 1.001), v = clamp((y + 0.5) / E - 0.5, 0, gh - 1.001), i = Math.max(0, u | 0), j = Math.max(0, v | 0), f = u - i, g = v - j, q = j * gw + i, r = i + 1 < gw ? 1 : 0, d = j + 1 < gh ? gw : 0;
			stain[p] = (patch[q] * (1 - f) + patch[q + r] * f) * (1 - g) + (patch[q + d] * (1 - f) + patch[q + d + r] * f) * g;
			T[p] -= stain[p];
		}
		const S = keen(along(T, w, h, cfg.sketchRun), w, h, cfg.sketchKeen);
		for (let p = 0; p < n; p++) S[p] += (T[p] - S[p]) * cfg.sketchRaw;
		return {T: S, stain, noise};
	}
	function chalky({T, noise}, pic, cfg) {
		let pale = 0, dark = 0, tone = 0;
		for (let p = 0; p < T.length; p++) { tone += pic.L[p]; if (T[p] < -4 * noise) pale++; else if (T[p] > 4 * noise) dark++; }
		return tone < cfg.brown * T.length || tone < cfg.toned * T.length && pale > Math.max(cfg.chalk * (pale + dark), 0.02 * T.length);
	}
	function keen(S, w, h, much) {
		const n = w * h, B = S.slice(), t = new Float32Array(n);
		for (const s of [1, w]) { t.set(B); for (let p = 2 * s; p < n - 2 * s; p++) B[p] = (t[p - 2 * s] + 4 * t[p - s] + 6 * t[p] + 4 * t[p + s] + t[p + 2 * s]) / 16; }
		for (let p = 0; p < n; p++) S[p] += much * (S[p] - B[p]);
		return S;
	}
	function along(T, w, h, run, broad = 2, trust = 2) {
		const n = w * h, xx = new Float32Array(n), xy = new Float32Array(n), yy = new Float32Array(n), out = new Float32Array(n), t = new Float32Array(n);
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const p = y * w + x, gx = (T[p + 1] - T[p - 1]) * 2 + T[p + 1 - w] - T[p - 1 - w] + T[p + 1 + w] - T[p - 1 + w], gy = (T[p + w] - T[p - w]) * 2 + T[p + w - 1] - T[p - w - 1] + T[p + w + 1] - T[p - w + 1];
			xx[p] = gx * gx; xy[p] = gx * gy; yy[p] = gy * gy;
		}
		for (const v of [xx, xy, yy]) for (let pass = 0; pass < broad; pass++) for (const s of [1, w]) { t.set(v); for (let p = 2 * s; p < n - 2 * s; p++) v[p] = (t[p - 2 * s] + 4 * t[p - s] + 6 * t[p] + 4 * t[p + s] + t[p + 2 * s]) / 16; }
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
			const d = (xx[p] - yy[p]) / 2, l = Math.hypot(d, xy[p]), whole = (xx[p] + yy[p]) / 2, sure = whole > 1e-9 ? (l / whole) ** trust : 0, a = 0.5 * Math.atan2(xy[p], d) + Math.PI / 2, dx = Math.cos(a), dy = Math.sin(a);
			let s = T[p], m = 1;
			for (let k = -run; k <= run; k++) {
				if (!k) continue;
				const u = clamp(x + dx * k, 0, w - 1.001), v = clamp(y + dy * k, 0, h - 1.001), i = u | 0, j = v | 0, f = u - i, g = v - j, q = j * w + i, c = (T[q] * (1 - f) + T[q + 1] * f) * (1 - g) + (T[q + w] * (1 - f) + T[q + w + 1] * f) * g, wt = sure * Math.exp(-1.5 * (k / run) ** 2);
				s += c * wt; m += wt;
			}
			const soft = (1 - sure) * 0.35;
			if (x && y && x < w - 1 && y < h - 1) { s += soft * (T[p - 1] + T[p + 1] + T[p - w] + T[p + w]); m += 4 * soft; }
			out[p] = s / m;
		}
		return out;
	}
	function levels(T, w, h, level) {
		const W = w + 2, H = h + 2, next = new Int32Array(2 * W * H).fill(-1), rings = [];
		const at = (x, y) => !x || !y || x > w || y > h ? level - 0.02 : T[(y - 1) * w + x - 1];
		for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
			const a = at(x, y), b = at(x + 1, y), c = at(x + 1, y + 1), d = at(x, y + 1), A = a > level, B = b > level, C = c > level, D = d > level;
			if (A === B && B === C && C === D) continue;
			const p = y * W + x, edge = [2 * p, 2 * (p + 1) + 1, 2 * (p + W), 2 * p + 1], from = [A, B, C, D], turn = [];
			for (let k = 0; k < 4; k++) if (from[k] !== from[(k + 1) & 3]) turn.push([edge[k], from[k]]);
			turn.forEach(([e, leaves], k) => { if (!leaves) next[e] = turn[(k + 1) % turn.length][0]; });
		}
		for (let s = 0; s < next.length; s++) {
			if (next[s] < 0) continue;
			const P = [];
			let area = 0, inside = -1;
			for (let e = s; next[e] >= 0;) {
				const q = e >> 1, x = q % W, y = (q - x) / W, dx = e & 1 ? 0 : 1, dy = 1 - dx, u = at(x, y), v = at(x + dx, y + dy), t = clamp((level - u) / (v - u), 0.02, 0.98), to = next[e];
				P.push(clamp(x + dx * t - 0.5, 0, w), clamp(y + dy * t - 0.5, 0, h));
				if (inside < 0) { const X = u > level ? x : x + dx, Y = u > level ? y : y + dy; inside = (Y - 1) * w + X - 1; }
				next[e] = -1; e = to;
			}
			for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) area += (P[j] * P[i + 1] - P[i] * P[j + 1]) / 2;
			rings.push({P: Float64Array.from(P), n: P.length / 2, area, inside, loop: true, square: [], sharp: 1});
		}
		return rings;
	}
	function soft(field, w, h) {
		const E = 12, gw = Math.ceil(w / E), gh = Math.ceil(h / E), R = new Float64Array(gw * gh), out = [], bump = d => d < 1 ? (1 + Math.cos(Math.PI * d)) / 2 : 0;
		for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) R[j * gw + i] = field[Math.min(h - 1, j * E + 6) * w + Math.min(w - 1, i * E + 6)];
		const sizes = [4, 7, 12, 20, 34, 56].filter(r => r < 1.6 * Math.max(gw, gh)), each = (x, y, rx, ry, f) => { for (let j = Math.max(0, Math.ceil(y - ry)); j < gh && j <= y + ry; j++) for (let i = Math.max(0, Math.ceil(x - rx)); i < gw && i <= x + rx; i++) { const b = bump(Math.hypot((i - x) / rx, (j - y) / ry)); if (b) f(j * gw + i, b); } };
		for (let turn = 0; turn < 24; turn++) {
			let best = null;
			const tryAt = (x, y, rx, ry) => { let a = 0, m = 0; each(x, y, rx, ry, (q, b) => { a += R[q] * b; m += b * b; }); if (m && (!best || a * a / m > best.won)) best = {x, y, rx, ry, a: a / m, won: a * a / m}; };
			for (const r of sizes) { const step = Math.max(1, r >> 1); for (let y = 0; y < gh + step; y += step) for (let x = 0; x < gw + step; x += step) tryAt(x, y, r, r); }
			for (const k of [1.4, 1.2, 1.1]) for (let moved = 3; moved; moved--) { const {x, y, rx, ry} = best, d = rx * (k - 1), e = ry * (k - 1); for (const [u, v, p, q] of [[d, 0, 1, 1], [-d, 0, 1, 1], [0, e, 1, 1], [0, -e, 1, 1], [0, 0, k, 1], [0, 0, 1 / k, 1], [0, 0, 1, k], [0, 0, 1, 1 / k]]) tryAt(x + u, y + v, Math.max(3, rx * p), Math.max(3, ry * q)); }
			if (best.won < 0.004 ** 2 * gw * gh * 0.06) break;
			each(best.x, best.y, best.rx, best.ry, (q, b) => { R[q] -= best.a * b; });
			out.push([(best.x * E) + 6, (best.y * E) + 6, best.rx * E, best.ry * E, best.a]);
		}
		return out;
	}
	function covers(rings, w, h) {
		let x0 = w, y0 = h, x1 = 0, y1 = 0;
		for (const {P} of rings) for (let i = 0; i < P.length; i += 2) { if (P[i] < x0) x0 = P[i]; if (P[i] > x1) x1 = P[i]; if (P[i + 1] < y0) y0 = P[i + 1]; if (P[i + 1] > y1) y1 = P[i + 1]; }
		x0 = Math.floor(x0); y0 = Math.floor(y0);
		const W = Math.ceil(x1) - x0 + 2, H = Math.ceil(y1) - y0, A = new Float32Array(W * H);
		for (const {P} of rings) for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) {
			let ax = P[j] - x0, ay = P[j + 1] - y0, bx = P[i] - x0, by = P[i + 1] - y0;
			if (ay === by) continue;
			const way = ay < by ? 1 : -1;
			if (way < 0) [ax, ay, bx, by] = [bx, by, ax, ay];
			const lean = (bx - ax) / (by - ay);
			for (let y = Math.floor(ay); y < by; y++) {
				const t = Math.max(ay, y), u = Math.min(by, y + 1), tall = (u - t) * way;
				if (u <= t) continue;
				let l = ax + (t - ay) * lean, r = ax + (u - ay) * lean;
				if (l > r) [l, r] = [r, l];
				const wide = r - l, row = y * W;
				let had = 0;
				for (let x = Math.floor(l); ; x++) {
					const end = x + 1, part = wide < 1e-9 ? (l < end ? end - l : 0) : ((q => q(end) - q(x))(v => v <= l ? 0 : v >= r ? v - (l + r) / 2 : (v - l) ** 2 / (2 * wide)));
					A[row + x] += tall * (part - had);
					had = part;
					if (end >= r) { A[row + x + 1] += tall * (1 - part); break; }
				}
			}
		}
		for (let y = 0; y < H; y++) for (let x = 0, sum = 0; x < W; x++) { sum += A[y * W + x]; A[y * W + x] = clamp(Math.abs(sum), 0, 1); }
		return {A, x0, y0, W, H};
	}
	function veils(under, pic, cfg, out, note, mask) {
		const {w, h} = pic, n = w * h, P = [pic.L, pic.U, pic.V], near = [-1, 1, -w, w];
		const write = (rings, hex, much) => {
			const pen = pathWriter(0, 0, GRID), fits = rings.map(g => fitLine(g, cfg, cfg.tolerance, cfg.sketchCalm)), trace = pen => { for (const f of fits) { pen.move(f.sx, f.sy); run(f, true, pen); pen.close(); } }, box = [w, h, 0, 0];
			trace(pen);
			for (const {P} of rings) for (let i = 0; i < P.length; i++) { const k = i & 1; if (P[i] < box[k]) box[k] = P[i]; if (P[i] > box[k + 2]) box[k + 2] = P[i]; }
			out.add(pen.text(), `fill="${hex}"${much < 1 ? ` fill-opacity="${String(much).slice(1)}"` : ''}`, [box[0] - 1, box[1] - 1, box[2] + 1, box[3] + 1]);
			if (!cfg.shapes) return note(hex, null, pen.points());
			const bw = Math.max(1, box[2] - box[0]), bh = Math.max(1, box[3] - box[1]), scale = Math.max(1, Math.min(16, Math.floor(262144 / Math.max(bw, bh)))), own = pathWriter(box[0], box[1], scale, true);
			trace(own);
			note(hex, {recognized: 'ornament', geom: {cx: box[0] + bw / 2, cy: box[1] + bh / 2, w: bw, h: bh, rot: 0}, ornament: {w: Math.round(bw * scale), h: Math.round(bh * scale), d: own.text(), nonzero: true}, ink: hex, ...(much < 1 && {opacity: much})}, pen.points());
		};
		return (T, level, over, held, least) => {
			const lab = new Int32Array(n), all = [null];
			for (let p = 0; p < n; p++) {
				if (lab[p] || !(T[p] > level)) continue;
				const list = [p], id = all.length;
				let peak = 0;
				lab[p] = id;
				for (let i = 0; i < list.length; i++) {
					const q = list[i], x = q % w;
					if (T[q] > peak) peak = T[q];
					for (const d of near) { const r = q + d; if (r >= 0 && r < n && !lab[r] && T[r] > level && !(d === -1 && !x) && !(d === 1 && x === w - 1)) { lab[r] = id; list.push(r); } }
				}
				all.push(peak < held ? null : []);
			}
			for (const g of levels(T, w, h, level)) if (Math.abs(g.area) >= least) all[lab[g.inside]]?.push(g);
			for (const rings of all) {
				if (!rings || !rings.length) continue;
				const {A, x0, y0, W, H} = covers(rings, w, h), sum = [0, 0, 0, 0, 0, 0, 0, 0], each = f => { for (let y = 0; y < H; y++) for (let x = 0, k = y * W, q = (y + y0) * w + x0; x < W && x + x0 < w; x++, k++, q++) if (A[k] > 0.002 && (!mask || mask[q])) f(q, A[k]); };
				each((q, part) => {
					const m = (T[q] > over ? 0.005 : 1) * part ** cfg.sketchFull;
					for (let c = 0; c < 3; c++) { sum[c] += P[c][q] * m; sum[c + 4] += under[c][q] * m; }
					sum[3] += m; sum[7] += m * part;
				});
				if (!(sum[7] > 0)) continue;
				const base = sum.slice(4, 7).map(v => v / sum[3]), step = base.map((v, c) => (sum[c] - v * sum[3]) / (sum[7] + (c ? 3 : 0.25))), rgb = v => { const r = v[0] + v[1] / CU, b = v[0] + v[2] / CV; return [r, (v[0] - 0.299 * r - 0.114 * b) / 0.587, b]; }, from = rgb(base), way = rgb(base.map((v, c) => v + step[c])).map((v, c) => v - from[c]);
				const far = Math.min(...way.map((v, c) => v < 0 ? (from[c] - 0.04) / -v : v > 0 ? (0.98 - from[c]) / v : Infinity)), much = clamp(Math.ceil(100 / far) / 100, 0.05, 1), ink = base.map((v, c) => v + step[c] / much);
				write(rings, colorOf([...ink, CO]).hex, much);
				each((q, part) => { for (let c = 0; c < 3; c++) under[c][q] += (ink[c] - under[c][q]) * much * part; });
			}
		};
	}
	function crowds(g, size, even, cfg) {
		const {N} = g, up = Int32Array.from({length: N}, (_, r) => r), find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; }, tiny = r => size[r] > 0 && size[r] <= cfg.hairPiece && !(size[r] >= 30 && even(r)), count = new Int32Array(N), area = new Int32Array(N), out = new Uint8Array(N);
		for (let i = 0; i < g.m; i++) if (tiny(g.a[i]) && tiny(g.b[i])) { const a = find(g.a[i]), b = find(g.b[i]); if (a !== b) up[a] = b; }
		for (let r = 0; r < N; r++) if (tiny(r)) { const t = find(r); count[t]++; area[t] += size[r]; }
		let any = false;
		for (let r = 0; r < N; r++) if (tiny(r)) { const t = find(r); if (count[t] >= cfg.hairCount && area[t] >= cfg.hairArea) out[r] = any = 1; }
		if (!any) return null;
		for (let pass = 0; pass < 2; pass++) {
			const by = new Float64Array(N), all = new Float64Array(N);
			for (let i = 0; i < g.m; i++) for (const [a, b] of [[g.a[i], g.b[i]], [g.b[i], g.a[i]]]) { all[a] += g.len[i]; if (out[b]) by[a] += g.len[i]; }
			for (let r = 0; r < N; r++) if (size[r] > 0 && size[r] <= cfg.hairPiece && by[r] > 0.6 * all[r]) out[r] = 1;
		}
		return out;
	}
	function hairs(mask, under, pic, cfg, out, note) {
		const {w, h} = pic, n = w * h, T = new Float32Array(n), first = Math.sqrt(cfg.limit) * cfg.hairFirst;
		for (let p = 0; p < n; p++) if (mask[p]) T[p] = under[0][p] - pic.L[p];
		const S = keen(along(T, w, h, cfg.hairRun, cfg.hairBroad, cfg.hairTrust), w, h, cfg.hairKeen);
		for (let p = 0; p < n; p++) if (!mask[p]) S[p] = 0;
		const pale = S.map(v => -v), layer = veils(under, pic, cfg, out, note, mask), cut = [1, 1.9, 3.2, 5].map(k => k * first);
		for (const F of [S, pale]) cut.forEach((c, k) => layer(F, c, cut[k + 1] ?? Infinity, c * 1.2, cfg.hairLeast));
	}
	function drawSketch({T, stain, noise, held}, pic, mix, cfg) {
		const {w, h} = pic, n = w * h, P = [pic.L, pic.U, pic.V, pic.O], out = pile(), shapes = [], hexes = new Set(), num = v => String(Math.round(v * GRID) + 0), least = cfg.sketchLeast;
		const sorted = T.filter((_, p) => p % 7 === 0).sort(), first = Math.max(cfg.sketchFirst * noise, cfg.sketchFloor), top = Math.max(first * 1.5, sorted[Math.floor(sorted.length * 0.997)]), K = cfg.sketchTones, cut = Array.from({length: K}, (_, k) => first + (top - first) * (k / K) ** 1.2);
		const bare = Int32Array.from({length: n}, (_, p) => p).filter(p => Math.abs(T[p]) < first), paint = makePaint(pic, {...pic, kind: new Uint8Array(n), even: mix.even}, cfg, () => [0, bare.length, bare], gradientName(pic)), sheet = paint.write(paint.fade(0)), near = [-1, 1, -w, w];
		let points = 4;
		const whole = [0, 0, w, h], say = (tag, hex, shape) => { out.put(tag, whole); hexes.add(hex); if (cfg.shapes && shape) shapes.push({...shape, ink: hex}); }, paper = fill => `<rect width="${num(w)}" height="${num(h)}" fill="${fill}"/>`;
		if (cfg.paper) { say(paper(sheet.fill), sheet.hex, {recognized: 'rect', style: 'solid', geom: {cx: w / 2, cy: h / 2, w, h, rot: 0}}); if (sheet.over) out.put(paper(sheet.over).replace('/>', ` fill-opacity="${sheet.share}"/>`), whole); }
		if (held) {
			const rings = levels(held, w, h, 0.5), pen = pathWriter(0, 0, GRID);
			for (const g of rings) { const f = fitLine(g, cfg, cfg.tolerance, 1); pen.move(f.sx, f.sy); run(f, true, pen); pen.close(); }
			if (rings.length) say(`<path d="${pen.text()}" fill="${sheet.fill}"/>`, sheet.hex, null);
		}
		const under = [0, 1, 2].map(() => new Float32Array(n)), layer = veils(under, pic, cfg, out, (hex, shape, more) => { hexes.add(hex); points += more; if (shape) shapes.push(shape); });
		const ground = paint.fade(0), tint = [0, 0, 0];
		let much = 1e-9;
		for (let i = 0; i < bare.length; i += 7) { const p = bare[i], t = paint.tone(ground, p % w + 0.5, (p / w | 0) + 0.5), s = stain[p]; much += s * s; for (let c = 0; c < 3; c++) tint[c] += (t[c] - P[c][p]) * s; }
		const id = gradientName(pic) + 's', most = 0.3, used = [false, false];
		if (cfg.paper) for (const [x, y, rx, ry, a] of soft(stain, w, h)) {
			const pale = a < 0 ? 1 : 0;
			used[pale] = true;
			out.put(`<ellipse cx="${num(x)}" cy="${num(y)}" rx="${num(rx)}" ry="${num(ry)}" fill="url(#${id}${pale})" opacity="${String(+(Math.min(1, Math.abs(a) / most)).toFixed(3)).replace(/^0/, '')}"/>`, whole);
		}
		used.forEach((u, pale) => {
			if (!u) return;
			const way = pale ? -1 : 1, dir = tint.map(v => way * v / much), c = colorOf([...dir.map((v, q) => ground.mean[q] - v * 0.4), CO]).hex, share = most / 0.4;
			paint.defs.push(`<radialGradient id="${id}${pale}">${[1, 0.93, 0.75, 0.5, 0.25, 0.07, 0].map((v, q) => `<stop offset="${String(+(q / 6).toFixed(3)).replace(/^0\./, '.')}" stop-color="${c}" stop-opacity="${String(+(v * share).toFixed(3)).replace(/^0\./, '.')}"/>`).join('')}</radialGradient>`);
		});
		for (let p = 0; p < n; p++) { const t = paint.tone(ground, p % w + 0.5, (p / w | 0) + 0.5); for (let c = 0; c < 3; c++) under[c][p] = t[c] - tint[c] / much * stain[p]; }
		const pale = T.map(v => -v);
		for (const F of cfg.paper ? [pale, T] : [T]) for (let k = 0; k < K; k++) layer(F, cut[k], cut[k + 1] ?? Infinity, first * cfg.sketchStain, least);
		return {out, shapes, hexes, paint, points: () => points};
	}
	function lift(rgba, w, h, cfg) {
		const n = w * h, C = [0, 1, 2].map(() => new Float32Array(n)), L = new Float32Array(n);
		for (let p = 0, o = 0; p < n; p++, o += 4) { if (rgba[o + 3] < 250) return null; for (let c = 0; c < 3; c++) C[c][p] = rgba[o + c] / 255; L[p] = 0.299 * C[0][p] + 0.587 * C[1][p] + 0.114 * C[2][p]; }
		const E = 8, gw = Math.ceil(w / E), gh = Math.ceil(h / E), m = gw * gh, P = [0, 1, 2].map(() => new Float32Array(m)), calm = new Float32Array(m), say = new Float32Array(m);
		for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
			const at = [], q = j * gw + i;
			for (let y = j * E; y < Math.min(h, j * E + E); y++) for (let x = i * E; x < Math.min(w, i * E + E); x++) at.push(y * w + x);
			at.sort((a, b) => L[a] - L[b]);
			const mid = at.slice(at.length * 0.4 | 0, Math.ceil(at.length * 0.8));
			for (let c = 0; c < 3; c++) P[c][q] = mid.reduce((s, p) => s + C[c][p], 0) / mid.length;
			calm[q] = L[at[at.length * 0.9 | 0]] - L[at[at.length * 0.1 | 0]];
		}
		const light = q => 0.299 * P[0][q] + 0.587 * P[1][q] + 0.114 * P[2][q], apart = (q, r) => Math.hypot(P[0][q] - P[0][r], P[1][q] - P[1][r], P[2][q] - P[2][r]);
		const quiet = Float32Array.from(calm).sort()[m * 0.3 | 0], still = Math.max(0.05, quiet * 2.5);
		const of = new Int32Array(m).fill(-1);
		let sheet = -1, most = 0, count = 0;
		for (let s = 0; s < m; s++) {
			if (of[s] >= 0 || calm[s] > still || light(s) < cfg.liftLight) continue;
			const list = [s];
			of[s] = count;
			for (let i = 0; i < list.length; i++) {
				const q = list[i], x = q % gw, y = (q - x) / gw;
				for (let v = Math.max(0, y - 3); v <= Math.min(gh - 1, y + 3); v++) for (let u = Math.max(0, x - 3); u <= Math.min(gw - 1, x + 3); u++) { const r = v * gw + u; if (of[r] < 0 && calm[r] <= still && light(r) >= cfg.liftLight && apart(q, r) < 0.035 * (1 + quiet * 4)) { of[r] = count; list.push(r); } }
			}
			if (list.length > most) { most = list.length; sheet = count; }
			count++;
		}
		const sides = [0, 0, 0, 0];
		for (let q = 0; q < m; q++) if (of[q] === sheet) { const x = q % gw, y = (q - x) / gw; if (x < 2) sides[0]++; if (x > gw - 3) sides[1]++; if (y < 2) sides[2]++; if (y > gh - 3) sides[3]++; }
		if (most < m * cfg.liftOpen || sides.filter(s => s < 2).length > 1) return null;
		for (let q = 0; q < m; q++) say[q] = of[q] === sheet ? 1 : 0;
		const row = q => { const u = 2 * (q % gw) / gw - 1, v = 2 * (q / gw | 0) / gh - 1; return [1, u, v, u * u, u * v, v * v]; }, trust = say.slice(), off = new Float32Array(m);
		let stray = 0.2;
		for (let pass = 0; pass < 10; pass++) {
			const A = Array.from({length: 6}, () => new Float64Array(9));
			for (let q = 0; q < m; q++) if (trust[q]) { const b = row(q); for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) A[r][c] += trust[q] * b[r] * b[c]; for (let c = 0; c < 3; c++) A[r][6 + c] += trust[q] * b[r] * P[c][q]; } }
			for (let k = 0; k < 6; k++) { A[k][k] += 1e-3; for (let r = 0; r < 6; r++) if (r !== k) { const f = A[r][k] / A[k][k]; for (let c = k; c < 9; c++) A[r][c] -= f * A[k][c]; } }
			for (let q = 0; q < m; q++) if (say[q]) { const b = row(q), d = P.map((v, c) => v[q] - b.reduce((s, t, k) => s + t * A[k][6 + c] / A[k][k], 0)); off[q] = Math.hypot(d[1], 2.5 * (d[0] - d[1]), 2.5 * (d[2] - d[1])); }
			const all = off.filter((_, q) => say[q]).sort();
			stray = Math.max(0.03, all[all.length >> 1] * 1.5);
			for (let q = 0; q < m; q++) trust[q] = say[q] / (1 + (off[q] / stray) ** 4);
		}
		for (let q = 0; q < m; q++) if (off[q] > cfg.liftStray * stray) say[q] = 0;
		const wide = (much, G, s, H) => { const W = Math.ceil(G / 2), V = Math.ceil(H / 2), out = new Float32Array(W * V), k = new Float32Array(W * V); for (let q = 0; q < G * H; q++) { const r = (q / G >> 1) * W + (q % G >> 1); out[r] += much[q] * s[q]; k[r] += s[q]; } for (let r = 0; r < W * V; r++) if (k[r]) out[r] /= k[r]; return [out, W, k.map(v => Math.min(1, v)), V]; };
		const fill = (much, G, s, H) => {
			if (G < 3 && H < 3) { let a = 0, k = 0; for (let q = 0; q < G * H; q++) { a += much[q] * s[q]; k += s[q]; } return much.map(() => a / (k || 1)); }
			const [low, W, t, V] = wide(much, G, s, H), under = fill(low, W, t, V), out = new Float32Array(G * H);
			for (let y = 0, q = 0; y < H; y++) for (let x = 0; x < G; x++, q++) { const u = clamp(x / 2 - 0.25, 0, W - 1), v = clamp(y / 2 - 0.25, 0, V - 1), i = u | 0, j = v | 0, r = i + 1 < W ? 1 : 0, d = j + 1 < V ? W : 0, a = j * W + i; out[q] = much[q] * s[q] + (1 - s[q]) * ((under[a] * (1 - u + i) + under[a + r] * (u - i)) * (1 - v + j) + (under[a + d] * (1 - u + i) + under[a + d + r] * (u - i)) * (v - j)); }
			return out;
		};
		const even = v => { const t = v.slice(); for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let s = 0, k = 0; for (let b = Math.max(0, y - 1); b <= Math.min(gh - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(gw - 1, x + 1); a++) { s += t[b * gw + a]; k++; } v[y * gw + x] = s / k; } return v; };
		const D = [0, 1, 2].map(() => new Float32Array(n)), far = new Float32Array(n);
		let S = P.map(v => even(even(fill(v, gw, say, gh))));
		const under = () => {
			for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
				const u = clamp((x + 0.5) / E - 0.5, 0, gw - 1), v = clamp((y + 0.5) / E - 0.5, 0, gh - 1), i = u | 0, j = v | 0, r = i + 1 < gw ? 1 : 0, d = j + 1 < gh ? gw : 0, a = j * gw + i, f = u - i, g = v - j;
				for (let c = 0; c < 3; c++) D[c][p] = C[c][p] - ((S[c][a] * (1 - f) + S[c][a + r] * f) * (1 - g) + (S[c][a + d] * (1 - f) + S[c][a + d + r] * f) * g);
			}
		};
		under();
		for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
			const q = j * gw + i, sum = [0, 0, 0];
			if (say[q] || calm[q] <= still) continue;
			let k = 0;
			for (let y = Math.max(1, j * E); y < Math.min(h - 1, j * E + E); y++) for (let x = Math.max(1, i * E); x < Math.min(w - 1, i * E + E); x++) {
				const p = y * w + x;
				if (Math.max(...[p, p - 1, p + 1, p - w, p + w].map(p => Math.hypot(D[0][p], D[1][p], D[2][p]) + 5 * Math.hypot(D[0][p] - D[1][p], D[2][p] - D[1][p]))) < 0.3) { k++; for (let c = 0; c < 3; c++) sum[c] += C[c][p]; }
			}
			if (k > 5) { say[q] = Math.min(1, k / 16) * 0.8; for (let c = 0; c < 3; c++) P[c][q] = sum[c] / k; }
		}
		S = P.map(v => even(even(fill(v, gw, say, gh))));
		under();
		const soft = D.map(v => { const t = new Float32Array(n), s = v.slice(); for (const k of [1, w]) { t.set(s); for (let p = k; p < n - k; p++) s[p] = (t[p - k] + 2 * t[p] + t[p + k]) / 4; } return s; });
		const measure = V => { for (let p = 0; p < n; p++) { const l = 0.299 * V[0][p] + 0.587 * V[1][p] + 0.114 * V[2][p]; far[p] = Math.hypot(l, cfg.liftHue * (V[0][p] - l), cfg.liftHue * (V[2][p] - l)); } };
		measure(soft);
		const calmest = Float32Array.from(far.filter((_, p) => p % 11 === 0 && of[((p / w | 0) / E | 0) * gw + ((p % w) / E | 0)] === sheet)).sort(), noise = calmest[calmest.length * 0.68 | 0] || 0, clean = noise < cfg.liftClean, first = Math.max(cfg.liftFirst, cfg.liftNoise * noise), sure = Math.max(cfg.liftSure, first * 1.7);
		if (clean) measure(D);
		const ink = new Uint8Array(n), near = [-w - 1, -w, 1 - w, -1, 1, w - 1, w, w + 1], seen = new Uint8Array(n), found = [];
		for (let s = 0; s < n; s++) {
			if (seen[s] || far[s] < sure) continue;
			const list = [s];
			let strong = 0;
			seen[s] = 1;
			for (let i = 0; i < list.length; i++) { const p = list[i], x = p % w; if (far[p] >= sure) strong++; for (const d of near) { const q = p + d; if (q >= 0 && q < n && !seen[q] && far[q] >= first && Math.abs(q % w - x) < 2) { seen[q] = 1; list.push(q); } } }
			if (clean || strong >= cfg.liftLeast) { const all = Float32Array.from(list, p => far[p]).sort(), k = list.length; found.push({list, strong, deep: all[k * 0.9 | 0], top: all[k - 1 - Math.floor(Math.min(k * 0.1, 2 * Math.sqrt(k)))]}); }
		}
		found.sort((a, b) => a.deep - b.deep);
		let half = found.reduce((s, f) => s + f.strong, 0) / 2, usual = 0;
		for (const f of found) { usual = f.deep; if ((half -= f.strong) < 0) break; }
		const stain = !clean ? usual * cfg.liftStain : 0;
		let line = [];
		for (const f of found) if (f.top > stain) for (const p of f.list) { ink[p] = 1; if (far[p] > stain * cfg.liftPale) line.push(p); }
		const grown = (from, steps) => { const at = new Uint8Array(n).fill(255); for (const p of from) at[p] = 0; for (let k = 1; k <= steps; k++) { const to = []; for (const p of from) for (const d of k & 1 ? sideways : near) { const q = p + d; if (q >= 0 && q < n && Math.abs(q % w - p % w) < 2 && at[q] > k) { at[q] = k; to.push(q); } } from = to; } return at; };
		const sideways = [-1, 1, -w, w], strong = grown(line, 2);
		const done = new Uint8Array(n);
		for (let s = 0; s < n; s++) {
			if (!ink[s] || strong[s] <= 2 || done[s]) continue;
			const list = [s];
			let held = 0, open = 0;
			done[s] = 1;
			for (let i = 0; i < list.length; i++) for (const d of sideways) { const p = list[i], q = p + d; if (q < 0 || q >= n || Math.abs(q % w - p % w) > 1) continue; if (!ink[q]) open++; else if (strong[q] <= 2) held++; else if (!done[q]) { done[q] = 1; list.push(q); } }
			if (held < cfg.liftHeld * (held + open)) for (const p of list) ink[p] = 0;
		}
		const r = Math.max(1, Math.round(Math.sqrt(n) / (clean ? 500 : 330))), next = (p, d) => { const q = p + d; return q < 0 || q >= n || (d === -1 && !(p % w)) || (d === 1 && p % w === w - 1) ? -1 : q; };
		line = [];
		for (let p = 0; p < n; p++) if (ink[p]) line.push(p);
		const gap = grown(line, r);
		const run = (from, mark, name, ok) => { const list = [from]; mark[from] = name; for (let i = 0; i < list.length; i++) for (const d of sideways) { const q = next(list[i], d); if (q >= 0 && !mark[q] && ok(q)) { mark[q] = name; list.push(q); } } return list; };
		const out = new Uint8Array(n), pool = new Int32Array(n), pools = [];
		for (let p = 0; p < n; p++) if (gap[p] > r && !pool[p]) { const list = run(p, pool, pools.length + 1, q => gap[q] > r); pools.push({list, rim: list.some(q => q < w || q >= n - w || q % w === 0 || q % w === w - 1)}); }
		const open = pools.reduce((s, a) => s + (a.rim ? a.list.length : 0), 0);
		let edge = [];
		for (const a of pools) if (a.rim || a.list.length > open * 2) for (const p of a.list) { out[p] = 1; edge.push(p); }
		for (let p = 0; p < n; p++) if (!ink[p] && !out[p] && (p < w || p >= n - w || p % w === 0 || p % w === w - 1)) { out[p] = 1; edge.push(p); }
		for (let k = 0; k < r; k++) { const to = []; for (const p of edge) for (const d of sideways) { const q = next(p, d); if (q >= 0 && !out[q] && !ink[q]) { out[q] = 1; to.push(q); } } edge = to; }
		pool.fill(0);
		for (let p = 0; p < n; p++) if (!ink[p] && !out[p] && !pool[p]) {
			const list = run(p, pool, 1, q => !ink[q] && !out[q]);
			let mouth = 0;
			for (const q of list) for (const d of sideways) { const e = next(q, d); if (e >= 0 && out[e] === 1) mouth++; }
			if (mouth && (mouth > 6 * r || list.length < cfg.liftRoom * r * r + 8 * mouth * mouth)) for (const q of list) out[q] = 2;
		}
		if (clean) {
			const rim = [];
			for (let p = 0; p < n; p++) if (out[p]) rim.push(p);
			const to = grown(rim, cfg.liftEye);
			pool.fill(0);
			for (let p = 0; p < n; p++) if (!ink[p] && !out[p] && !pool[p]) { const list = run(p, pool, 1, q => !ink[q] && !out[q]); if (list.length < cfg.liftEye ** 2 && list.every(q => to[q] <= cfg.liftEye)) for (const q of list) out[q] = 2; }
		}
		let pale = 0, dark = 0;
		for (let p = 0; p < n; p++) if (ink[p]) { const l = 0.299 * D[0][p] + 0.587 * D[1][p] + 0.114 * D[2][p]; if (l > first) pale++; else if (l < -first) dark++; }
		const tone = S.reduce((s, v, c) => s + v.reduce((a, b) => a + b, 0) / m * [0.299, 0.587, 0.114][c], 0);
		const made = new Uint8Array(rgba.length), cover = new Float32Array(n).fill(1), by = new Int32Array(n).fill(-1), size = p => D[0][p] ** 2 + D[1][p] ** 2 + D[2][p] ** 2, dot = (p, q) => D[0][p] * D[0][q] + D[1][p] * D[1][q] + D[2][p] * D[2][q], rim = [];
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
			let bare = false, best = -1, much = 0;
			for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) { const q = v * w + u; if (out[q]) bare = true; else if ((!out[p] || Math.max(Math.abs(u - x), Math.abs(v - y)) < 2) && size(q) > much) { much = size(q); best = q; } }
			if (bare) { cover[p] = 0; if (best >= 0) { by[p] = best; rim.push(p); } }
		}
		const ends = Int32Array.from(rim, p => { let f = by[p]; for (let k = 0; k < 2; k++) { const g = by[f]; if (g < 0 || size(g) <= size(f) || dot(f, g) < 0.95 * Math.sqrt(size(f) * size(g))) break; f = g; } return f; });
		rim.forEach((p, i) => { const f = by[p] = ends[i], much = size(f); cover[p] = much < (first * 1.3) ** 2 ? (out[p] ? 0 : 1) : clamp(clean ? dot(p, f) / much : (dot(p, f) / much - cfg.liftFrom) / (cfg.liftTo - cfg.liftFrom), 0, 1); });
		const smooth = clean ? cover : along(cover, w, h, 2);
		for (let p = 0, o = 0; p < n; p++, o += 4) {
			const f = by[p], a = f < 0 ? cover[p] : smooth[p];
			if (a < 0.02) continue;
			for (let c = 0; c < 3; c++) made[o + c] = 255 * clamp(f < 0 || a > 0.98 ? C[c][p] : a > 0.6 ? C[c][p] - D[c][p] + D[c][p] / a : C[c][f], 0, 1) + 0.5;
			made[o + 3] = a * 255 + 0.5;
		}
		line = [];
		for (let p = 0; p < n; p++) if (out[p]) line.push(p);
		const deep = grown(line, 5), core = [];
		pool.fill(0);
		for (let p = 0; p < n; p++) if (deep[p] > 5 && !pool[p]) { const list = run(p, pool, 1, q => deep[q] > 5), bare = list.reduce((s, q) => s + (ink[q] ? 0 : 1), 0); if (bare > n * cfg.liftHold && bare > list.length * cfg.liftBare) for (const q of list) core.push(q); }
		return {rgba: made, inside: Float32Array.from(grown(core, 4), v => v < 5 ? 1 : 0), keep: usual < cfg.faint || tone < cfg.toned && pale > cfg.chalk * (pale + dark)};
	}

	function flatStats(lab, N, mix, w, h) {
		const {kind, L, U, V, O} = mix, S = new Float64Array(N * 5), n = w * h;
		for (let p = 0; p < n; p++) { if (kind[p] === MIX) continue; const o = lab[p] * 5; S[o]++; S[o + 1] += L[p]; S[o + 2] += U[p]; S[o + 3] += V[p]; S[o + 4] += O[p]; }
		const price = (a, b) => {
			const o = a * 5, q = b * 5, na = S[o], nb = S[q];
			if (!na || !nb) return 0;
			const l = S[o + 1] / na - S[q + 1] / nb, u = S[o + 2] / na - S[q + 2] / nb, v = S[o + 3] / na - S[q + 3] / nb, t = S[o + 4] / na - S[q + 4] / nb;
			return na * nb / (na + nb) * (l * l + u * u + v * v + t * t);
		};
		const merge = (a, b) => { for (let k = 0; k < 5; k++) S[a * 5 + k] += S[b * 5 + k]; };
		merge.move = (r, k) => { for (let i = 0; i < 5; i++) S[k * 5 + i] = S[r * 5 + i]; };
		merge.size = r => S[r * 5];
		return {S, price, merge};
	}

	const M = 19;
	function shadeStats(lab, N, mix, w, h, cfg) {
		const {kind, L, U, V, O} = mix, S = new Float64Array(N * M), side = Math.max(w, h) / 2, slope = cfg.gradients ? cfg.slope * cfg.limit : Infinity, cross = cfg.cross * cfg.limit, E = new Float64Array(N), T = new Float64Array(M);
		for (let y = 0, p = 0; y < h; y++) {
			const yn = (y + 0.5 - h / 2) / side;
			for (let x = 0; x < w; x++, p++) {
				if (kind[p] === MIX) continue;
				const xn = (x + 0.5 - w / 2) / side, l = L[p], u = U[p], v = V[p], t = O[p], o = lab[p] * M;
				S[o]++; S[o + 1] += xn; S[o + 2] += yn; S[o + 3] += xn * xn; S[o + 4] += xn * yn; S[o + 5] += yn * yn;
				S[o + 6] += l; S[o + 7] += u; S[o + 8] += v; S[o + 9] += t;
				S[o + 10] += xn * l; S[o + 11] += xn * u; S[o + 12] += xn * v; S[o + 13] += xn * t;
				S[o + 14] += yn * l; S[o + 15] += yn * u; S[o + 16] += yn * v; S[o + 17] += yn * t;
				S[o + 18] += l * l + u * u + v * v + t * t;
			}
		}
		const flat = (Q, o) => Math.max(0, Q[o + 18] - (Q[o + 6] * Q[o + 6] + Q[o + 7] * Q[o + 7] + Q[o + 8] * Q[o + 8] + Q[o + 9] * Q[o + 9]) / (Q[o] || 1));
		const fault = (Q, o, f) => {
			if (f < slope) return f;
			const n = Q[o], mx = Q[o + 1] / n, my = Q[o + 2] / n, xx = Q[o + 3] - n * mx * mx, xy = Q[o + 4] - n * mx * my, yy = Q[o + 5] - n * my * my;
			if (!(xx > 1e-12 && xx * yy - xy * xy > 1e-6 * xx * yy)) return f;
			const l1 = Math.sqrt(xx), m = xy / l1, l2 = Math.sqrt(yy - m * m);
			let a = 0, b = 0, c = 0;
			for (let k = 6; k < 10; k++) { const z = (Q[o + 4 + k] - mx * Q[o + k]) / l1, q = (Q[o + 8 + k] - my * Q[o + k] - m * z) / l2; a += z * z; b += z * q; c += q * q; }
			const d = Math.sqrt((a - c) * (a - c) / 4 + b * b), one = (a + c) / 2 + d, two = Math.max(0, (a + c) / 2 - d);
			return Math.min(f, Math.max(0, f - one) + slope, Math.sqrt(one / n) + Math.sqrt(two / n) < 0.2 ? Math.max(0, f - one - two) + cross : f);
		};
		for (let r = 0; r < N; r++) E[r] = fault(S, r * M, flat(S, r * M));
		const price = (a, b) => {
			const o = a * M, q = b * M, n = S[o] + S[q] || 1, l = S[o + 6] + S[q + 6], u = S[o + 7] + S[q + 7], v = S[o + 8] + S[q + 8], t = S[o + 9] + S[q + 9], f = Math.max(0, S[o + 18] + S[q + 18] - (l * l + u * u + v * v + t * t) / n);
			if (f < slope) return f - E[a] - E[b];
			for (let k = 0; k < M; k++) T[k] = S[o + k] + S[q + k];
			return fault(T, 0, f) - E[a] - E[b];
		};
		const merge = (a, b) => { const o = a * M, q = b * M; for (let k = 0; k < M; k++) S[o + k] += S[q + k]; E[a] = fault(S, o, flat(S, o)); };
		merge.size = r => S[r * M];
		merge.move = (r, k) => { S.copyWithin(k * M, r * M, r * M + M); E[k] = E[r]; };
		return {S, E, flat, price, merge, painted: new Map()};
	}

	function shades(st, N, w, h) {
		const {S, E, flat} = st, C = new Float32Array(N * 12), side = Math.max(w, h) / 2;
		for (let r = 0; r < N; r++) {
			const o = r * M, n = S[o] || 1, mx = S[o + 1] / n, my = S[o + 2] / n, xx = S[o + 3] - n * mx * mx, xy = S[o + 4] - n * mx * my, yy = S[o + 5] - n * my * my, det = xx * yy - xy * xy;
			const slopes = E[r] < flat(S, o) - 1e-12 && det > 1e-12;
			for (let k = 0; k < 4; k++) {
				const m = S[o + 6 + k] / n, cx = S[o + 10 + k] - n * mx * m, cy = S[o + 14 + k] - n * my * m, gx = slopes ? (yy * cx - xy * cy) / det : 0, gy = slopes ? (xx * cy - xy * cx) / det : 0;
				C[r * 12 + k * 3] = m - gx * mx - gy * my; C[r * 12 + k * 3 + 1] = gx; C[r * 12 + k * 3 + 2] = gy;
			}
		}
		return (r, p, {L, U, V, O}) => {
			const o = r * 12, x = (p % w + 0.5 - w / 2) / side, y = ((p / w | 0) + 0.5 - h / 2) / side;
			return (L[p] - C[o] - x * C[o + 1] - y * C[o + 2]) ** 2 + (U[p] - C[o + 3] - x * C[o + 4] - y * C[o + 5]) ** 2 + (V[p] - C[o + 6] - x * C[o + 7] - y * C[o + 8]) ** 2 + (O[p] - C[o + 9] - x * C[o + 10] - y * C[o + 11]) ** 2;
		};
	}
	function relax(lab, N, st, mix, w, h, cfg) {
		const {kind} = mix, shade = shades(st, N, w, h), apart = (r, p) => { const f = st.painted.get(r); return f ? st.off(f, p % w + 0.5, (p / w | 0) + 0.5, p) : shade(r, p, mix); }, n = w * h, near = [-w - 1, -w, 1 - w, -1, 1, w - 1, w, w + 1], cost = [SLANTED, STRAIGHT, SLANTED, STRAIGHT, STRAIGHT, SLANTED, STRAIGHT, SLANTED], left = new Int32Array(N);
		for (let p = 0; p < n; p++) left[lab[p]]++;
		let list = new Int32Array(n), next = new Int32Array(n), m = 0;
		const when = new Uint8Array(n);
		const add = (p, t) => { const x = p % w; if (when[p] === t || kind[p] === MIX || !x || x === w - 1 || p < w || p >= n - w) return; when[p] = t; next[m++] = p; };
		for (let p = w; p < n - w; p++) { const r = lab[p]; if (lab[p - 1] !== r || lab[p + 1] !== r || lab[p - w] !== r || lab[p + w] !== r) add(p, 1); }
		for (let pass = 0; pass < cfg.relax; pass++) {
			[list, next] = [next, list];
			const c = m, t = pass + 2;
			m = 0;
			for (let i = 0; i < c; i++) {
				const p = list[pass & 1 ? c - 1 - i : i], r = lab[p];
				let rim = 0;
				for (let k = 0; k < 8; k++) if (lab[p + near[k]] !== r) rim += cost[k];
				if (!rim || left[r] < 2) continue;
				let best = r, least = apart(r, p) + cfg.limit * rim;
				for (let k = 0; k < 8; k++) {
					const q = lab[p + near[k]];
					if (q === r || q === best) continue;
					let len = 0;
					for (let j = 0; j < 8; j++) if (lab[p + near[j]] !== q) len += cost[j];
					const e = apart(q, p) + cfg.limit * len;
					if (e < least) { least = e; best = q; }
				}
				if (best !== r) { left[r]--; left[best]++; lab[p] = best; add(p, t); for (let k = 0; k < 8; k++) add(p + near[k], t); }
			}
		}
		for (let p = 0; p < n; p++) if (kind[p] === MIX && kind[mix.way[p]] !== MIX) lab[p] = lab[mix.way[p]];
	}

	function meet(lab, N, pic, mix) {
		const {L, U, V, O, w, h} = pic, P = [L, U, V, O], left = new Int32Array(N), ring = [-w - 1, -w, 1 - w, 1, w + 1, w, w - 1, -1], todo = [];
		for (const r of lab) left[r]++;
		for (let y = 4; y < h - 4; y++) for (let x = 4; x < w - 4; x++) {
			const p = y * w + x;
			if ((!mix.kind[p] && left[lab[p]] > 3) || (lab[p - 1] === lab[p] && lab[p + 1] === lab[p] && lab[p - w] === lab[p] && lab[p + w] === lab[p])) continue;
			const seen = [];
			for (let v = -4; v <= 4; v++) for (let u = -4; u <= 4; u++) if (!seen.includes(lab[p + v * w + u])) seen.push(lab[p + v * w + u]);
			if (seen.length > 2 && seen.length < 6) todo.push([p, seen]);
		}
		for (let pass = 0; pass < 2; pass++) for (const [p, seen] of todo) {
			const r = lab[p], crumb = left[r] < 4, cores = [];
			for (const q of seen) {
				if (crumb && q === r) continue;
				const c = [0, 0, 0, 0];
				let k = 0;
				for (let R = 1; R <= 3 && !k; R++) for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) { const e = p + v * w + u; if (e >= 0 && e < lab.length && Math.abs(e % w - p % w) <= R && lab[e] === q && !mix.kind[e]) { k++; for (let i = 0; i < 4; i++) c[i] += P[i][e]; } }
				if (k) cores.push({q, c: c.map(v => v / k)});
			}
			if (cores.filter((a, i) => cores.every((b, j) => j >= i || a.c.reduce((s, v, k) => s + (v - b.c[k]) ** 2, 0) > 0.0015)).length < 3) continue;
			if (!crumb && !cores.some(c => c.q === r)) continue;
			let best = null, own = Infinity;
			const far = c => c.reduce((s, v, k) => s + (P[k][p] - v) ** 2, 0), like = cores.reduce((a, b) => far(b.c) < far(a.c) ? b : a), mine = cores.find(c => c.q === r);
			if (like !== mine && far(like.c) < 3e-4 && (!mine || far(mine.c) > 8 * far(like.c) + 1e-3)) best = {off: 0, to: like.q, t: 1};
			else for (let i = 0; i < cores.length; i++) for (let j = 0; j < i; j++) {
				const a = cores[i], b = cores[j], dd = a.c.reduce((s, v, k) => s + (b.c[k] - v) ** 2, 0) || 1, t = clamp(a.c.reduce((s, v, k) => s + (P[k][p] - v) * (b.c[k] - v), 0) / dd, 0, 1), off = a.c.reduce((s, v, k) => s + (P[k][p] - v - t * (b.c[k] - v)) ** 2, 0), to = t > 0.5 ? b.q : a.q;
				if (to === r) own = Math.min(own, off);
				if (!best || off < best.off) best = {off, to, t: Math.abs(t - 0.5)};
			}
			if (crumb ? best.off > 2e-3 : best.to === r || best.t < 0.1 || own < best.off * 2 + 2e-4 || left[r] < 4) continue;
			if (![1, 3, 5, 7].some(k => lab[p + ring[k]] === best.to)) continue;
			let turns = 0;
			for (let k = 0; k < 8; k++) if (lab[p + ring[k]] === r && lab[p + ring[(k + 1) % 8]] !== r) turns++;
			if (turns > 1 && !crumb) continue;
			left[r]--; left[best.to]++; lab[p] = best.to;
		}
	}

	function washes(lab, g, st, pic, mix, cfg, relabel) {
		const {w, h} = pic, {kind, L, U, V, O} = mix, n = w * h, N = g.N, size = new Int32Array(N), LEAST = mix.even > 0.3 ? cfg.washSmall : Math.min(cfg.washLeast, 20 + n / 1000), pairs = new Map(), soft = (cfg.softest + 2.5 * cfg.grain) ** 2;
		for (let p = 0; p < n; p++) size[lab[p]]++;
		const clear = r => st.S[r * M + 9] < 0.03 * CO * st.S[r * M];
		const meet = (p, q) => {
			const a = Math.min(lab[p], lab[q]), b = Math.max(lab[p], lab[q]);
			if (a === b || size[a] < LEAST || size[b] < LEAST || clear(a) !== clear(b)) return;
			const k = a * N + b;
			let e = pairs.get(k);
			if (!e) pairs.set(k, e = {a, b, len: 0, step: 0, n: 0});
			e.len += STRAIGHT * 1.3;
			e.n++; e.step += kind[p] === MIX || kind[q] === MIX ? 4 * soft : Math.min(4 * soft, (L[p] - L[q]) ** 2 + (U[p] - U[q]) ** 2 + (V[p] - V[q]) ** 2 + (O[p] - O[q]) ** 2);
		};
		const off = new Int32Array(N + 1), pix = new Int32Array(n), sort = () => {
			for (let r = 0; r < N; r++) off[r + 1] = off[r] + size[r];
			const cur = off.slice(0, N);
			for (let p = 0; p < n; p++) pix[cur[lab[p]]++] = p;
		};
		sort();
		const members = Array.from({length: N}, (_, r) => [r]), paint = makePaint(pic, mix, {...cfg, trial: mix.even < 0.3, samples: cfg.washSamples, finest: cfg.washFinest}, r => [off[r], off[r + 1], pix], ''), own = new Float64Array(N).fill(-1), to = new Int32Array(N);
		const lies = (f, r) => { let e = 0, k = 0; for (let i = off[r], step = Math.ceil(size[r] / 60); i < off[r + 1]; i += step) { const p = pix[i]; if (kind[p] === MIX) continue; k++; e += paint.off(f, p % w + 0.5, (p / w | 0) + 0.5, p); } return e / (k || 1) * size[r]; };
		const leans = (f, r) => { const m = [0, 0, 0, 0]; let k = 0; for (let i = off[r], step = Math.ceil(size[r] / 200); i < off[r + 1]; i += step) { const p = pix[i], t = paint.tone(f, p % w + 0.5, (p / w | 0) + 0.5); k++; m[0] += L[p] - t[0]; m[1] += U[p] - t[1]; m[2] += V[p] - t[2]; m[3] += O[p] - t[3]; } return Math.hypot(...m) / (k || 1); };
		const onePaper = () => {
			const part = new Int32Array(N), rim = new Float64Array(N);
			for (let p = 0; p < n; p++) part[lab[p]] += mix.paper[p];
			for (let i = 0; i < g.m; i++) { rim[g.a[i]] += g.len[i]; rim[g.b[i]] += g.len[i]; }
			const all = Array.from(size.keys()).filter(r => part[r] > size[r] * 0.6).sort((a, b) => size[b] - size[a]);
			if (all.length < 2) return -1;
			let one = all.filter((r, i) => !i || (i < 40 && size[r] >= Math.min(200, 20 + n / 1000))), f = null;
			for (let tries = 0; tries < 6; tries++) {
				f = paint.fade(...one);
				const good = one.filter((r, i) => !i || leans(f, r) < cfg.sheetLean / 255 && lies(f, r) < cost(r) + size[r] * (cfg.sheetGive / 255) ** 2 + cfg.limit * cfg.own);
				if (good.length === one.length) break;
				one = good;
			}
			const noise = lies(f, one[0]) / size[one[0]], sheet = new Set(one);
			for (const r of all) if (!sheet.has(r) && lies(f, r) < size[r] * noise * 2 + cfg.limit * rim[r] * 0.5 && leans(f, r) < cfg.sheetLean / 255) one.push(r);
			if (one.length < 2 || one.reduce((s, r) => s + size[r], 0) < n / 2) return -1;
			const base = one[0];
			for (const r of one) { to[r] = base; if (r !== base) { size[base] += size[r]; size[r] = 0; } }
			for (let p = 0; p < n; p++) lab[p] = to[lab[p]];
			sort();
			own.fill(-1);
			return base;
		};
		const cost = r => own[r] < 0 ? own[r] = paint.fade(...members[r]).cost : own[r], near = Array.from({length: N}, () => new Set());
		const gain = e => {
			if (e.len < 6 || e.step > soft * e.n) return 0;
			const f = paint.fade(...members[e.a], ...members[e.b]), off = f.cost - cost(e.a) - cost(e.b), held = q => members[q].reduce((s, r) => s + size[r], 0), a = held(e.a), b = held(e.b), less = a < b ? e.a : e.b, most = cfg.washOff ** 2 * Math.min(a, b);
			return off > 2 * most || members[less].reduce((s, r) => s + lies(f, r), 0) - cost(less) > most ? 0 : (cfg.limit * (e.len * cfg.bandy + cfg.own) - off) / (e.len + cfg.own);
		};
		for (let r = 0; r < N; r++) to[r] = r;
		const sheet = mix.paper ? onePaper() : -1;
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) { if (x) meet(p, p - 1); if (y) meet(p, p - w); }
		let live = [...pairs.values()];
		for (const e of live) { near[e.a].add(e); near[e.b].add(e); e.gain = gain(e); }
		for (let round = 0; round < 30; round++) {
			live = live.filter(e => e.a !== e.b && e.gain > 0).sort((a, b) => b.gain - a.gain);
			const used = new Set(), fresh = new Set();
			for (const e of live) {
				if (used.has(e.a) || used.has(e.b)) continue;
				const {a, b} = e;
				used.add(a); used.add(b);
				members[a] = [...members[a], ...members[b]]; own[a] = -1; to[b] = a;
				for (const f of near[b]) {
					if (f === e || f.a === f.b) continue;
					const c = f.a === b ? f.b : f.a;
					let same = null;
					for (const q of near[a]) if (q !== f && q.a !== q.b && (q.a === c || q.b === c)) { same = q; break; }
					if (c === a) { f.a = f.b = a; continue; }
					if (same) { same.len += f.len; same.step += f.step; same.n += f.n; f.a = f.b = a; } else { f.a = a; f.b = c; near[a].add(f); fresh.add(f); }
				}
				e.a = e.b = a;
				for (const q of near[a]) if (q.a !== q.b) fresh.add(q);
			}
			if (!used.size) break;
			const all = new Set(live);
			for (const e of fresh) if (e.a !== e.b) { e.gain = gain(e); all.add(e); }
			live = [...all];
		}
		const root = r => { while (to[r] !== r) r = to[r]; return r; };
		for (let r = 0; r < N; r++) { const t = root(r); if (t !== r) st.merge(t, r); to[r] = t; }
		for (let r = 0; r < N; r++) if ((members[r].length > 1 || r === sheet) && to[r] === r) { const f = paint.fade(...members[r]); if (f.line || f.ball) st.painted.set(r, f); }
		st.off = paint.off;
		relabel(to);
	}

	function bodies(lab, N, shade, mix, w, h, cfg, relabel) {
		const n = w * h, g = touching(lab, w, h, N), size = new Int32Array(N);
		for (let p = 0; p < n; p++) size[lab[p]]++;
		const rest = new Float64Array(N), {L} = mix;
		for (let p = w; p < n - w; p++) { const r = lab[p]; if (mix.kind[p] !== MIX && lab[p - 1] === r && lab[p + 1] === r && lab[p - w] === r && lab[p + w] === r) { rest[r] += (L[p] - (L[p - 1] + L[p + 1] + L[p - w] + L[p + w]) / 4) ** 2; } }
		const in_ = crowds(g, size, r => rest[r] < size[r] * cfg.hairRough ** 2, cfg);
		if (!in_) return null;
		const mask = new Uint8Array(n), merge = (a, b) => { shade.merge(a, b); shade.painted.delete(a); shade.painted.delete(b); };
		for (let p = 0; p < n; p++) mask[p] = in_[lab[p]] && mix.O[p] > CO * 0.97 ? 1 : 0;
		merge.size = shade.merge.size;
		merge.move = (r, k) => { shade.merge.move(r, k); in_[k] = in_[r]; const f = shade.painted.get(r); shade.painted.delete(r); if (f) shade.painted.set(k, f); else shade.painted.delete(k); };
		const hue = (p, q) => { const S = shade.S, a = S[p * M], b = S[q * M]; return a && b ? a * b / (a + b) * ((S[p * M + 7] / a - S[q * M + 7] / b) ** 2 + (S[p * M + 8] / a - S[q * M + 8] / b) ** 2) : 0; };
		relabel(join(g, (p, q) => in_[p] && in_[q] ? shade.price(p, q) / cfg.hairCalm + cfg.hairHue * hue(p, q) : 1e9, merge, {...cfg, dust: 0}, cfg.limit * cfg.early, cfg.limit));
		shade.N = g.N;
		return mask;
	}

	function regions(pic, mix, cfg) {
		const {w, h} = pic, {lab, N} = firstRegions(pic, mix, cfg), g = touching(lab, w, h, N), n = w * h;
		const relabel = to => { for (let p = 0; p < n; p++) lab[p] = to[lab[p]]; };
		const flat = flatStats(lab, N, mix, w, h);
		relabel(join(g, flat.price, flat.merge, cfg, cfg.limit / cfg.start, cfg.gradients ? cfg.limit * cfg.early : cfg.limit));
		const shade = shadeStats(lab, g.N, mix, w, h, cfg);
		relabel(join(g, shade.price, shade.merge, cfg, cfg.limit * cfg.early / 2, cfg.limit));
		if (cfg.gradients) washes(lab, g, shade, pic, mix, cfg, relabel);
		for (let price = cfg.limit * 1.4; g.N > (cfg.shapes || Infinity) * (cfg.mode === 'coloring' ? 0.3 : 0.95) && price < 99; price *= 1.4) relabel(join(g, shade.price, shade.merge, cfg, price / 1.4, price));
		const hair = cfg.hairs && n <= cfg.hairLarge ? bodies(lab, g.N, shade, mix, w, h, cfg, relabel) : null;
		relax(lab, shade.N ?? g.N, shade, mix, w, h, cfg);
		if (mix.even >= 0.3) meet(lab, shade.N ?? g.N, pic, mix);
		const name = new Int32Array(shade.N ?? g.N).fill(-1);
		let count = 0;
		for (let p = 0; p < n; p++) { if (name[lab[p]] < 0) name[lab[p]] = count++; lab[p] = name[lab[p]]; }
		return {lab, N: count, hair};
	}

	function corners(P, n, closed, cfg, sure, least) {
		const arm = Math.min(cfg.arm, closed ? n >> 2 : cfg.arm), found = [];
		if (arm < 2) return sure || found;
		const at = i => closed ? (i % n + n) % n : i;
		const side = (i, dir) => {
			let sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, best = null;
			const x0 = P[2 * i], y0 = P[2 * i + 1];
			for (let j = 1; j <= arm; j++) {
				const q = i + dir * j;
				if (!closed && (q < 0 || q >= n)) break;
				const x = P[2 * at(q)] - x0, y = P[2 * at(q) + 1] - y0;
				sx += x; sy += y; xx += x * x; xy += x * y; yy += y * y;
				if (j < 2) continue;
				const mx = sx / j, my = sy / j, vx = xx / j - mx * mx, vm = xy / j - mx * my, vy = yy / j - my * my, bend = Math.sqrt(Math.max(0, (vx + vy) / 2 - Math.hypot((vx - vy) / 2, vm)));
				if (best && bend > cfg.armBend + (j > 5 ? cfg.armGive : 0)) continue;
				const a = 0.5 * Math.atan2(2 * vm, vx - vy), near = at(i + dir);
				let cx = Math.cos(a), cy = Math.sin(a);
				if (cx * (x + x0 - P[2 * near]) + cy * (y + y0 - P[2 * near + 1]) < 0) { cx = -cx; cy = -cy; }
				best = {x: mx + x0, y: my + y0, cx, cy, bend, k: j};
			}
			return best;
		};
		const turn = new Float32Array(n), spot = new Float64Array(2 * n), worn = new Float32Array(n).fill(0.9);
		for (let i = 0; i < n; i++) {
			const l = at(Math.max(closed ? -n : 0, i - 3)), r = at(closed ? i + 3 : Math.min(n - 1, i + 3)), ux = P[2 * i] - P[2 * l], uy = P[2 * i + 1] - P[2 * l + 1], vx = P[2 * r] - P[2 * i], vy = P[2 * r + 1] - P[2 * i + 1];
			if (n > 8 && ux * vx + uy * vy > 0.94 * Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy))) continue;
			const a = side(i, -1), b = side(i, 1);
			if (!a || !b) continue;
			const cross = a.cx * b.cy - a.cy * b.cx, dot = -(a.cx * b.cx + a.cy * b.cy), angle = Math.atan2(Math.abs(cross), dot) * 57.29578;
			if (angle < least + cfg.cornerShort * Math.max(0, 5 - Math.min(a.k, b.k))) continue;
			let x = P[2 * i], y = P[2 * i + 1], off = 0;
			if (Math.abs(cross) > 0.25 && Math.min(a.k, b.k) >= cfg.armLeast) {
				const t = ((b.x - a.x) * b.cy - (b.y - a.y) * b.cx) / cross, cx = a.x + t * a.cx, cy = a.y + t * a.cy;
				off = Math.hypot(cx - x, cy - y);
				if (off <= cfg.spotMost || (Math.min(a.k, b.k) >= 6 && off <= 0.7 + angle * cfg.tip)) { x = cx; y = cy; } else off = 0;
			}
			turn[i] = angle * (1 - 0.8 * Math.min(1, a.bend + b.bend)) * (1 - 0.2 * Math.min(1, off)); spot[2 * i] = x; spot[2 * i + 1] = y; worn[i] = Math.max(0.9, off + 0.7);
			if (turn[i] < least * 0.75) turn[i] = 0;
		}
		if (sure) for (const c of sure) { for (let d = -2; d <= 2; d++) if (closed || (c.i + d >= 0 && c.i + d < n)) turn[at(c.i + d)] = 0; turn[c.i] = 1e3; spot[2 * c.i] = c.x; spot[2 * c.i + 1] = c.y; }
		for (let i = 0; i < n; i++) {
			if (!turn[i]) continue;
			let top = true;
			for (let j = 1; j <= 2 && top; j++) for (const d of [-j, j]) { if (!closed && (i + d < 0 || i + d >= n)) continue; const q = at(i + d); if (turn[q] > turn[i] || (turn[q] === turn[i] && d < 0)) top = false; }
			if (top || turn[i] === 1e3) found.push({i, x: spot[2 * i], y: spot[2 * i + 1], worn: worn[i]});
		}
		return found;
	}
	let FX = new Float64Array(1024), FY = new Float64Array(1024), U1 = new Float64Array(1024), OFF = new Float64Array(1024);
	function arcSpan(n, tol, segs) {
		let mx = 0, my = 0, uu = 0, uv = 0, vv = 0, ru = 0, rv = 0, rr = 0;
		for (let i = 0; i < n; i++) { mx += FX[i] / n; my += FY[i] / n; }
		for (let i = 0; i < n; i++) { const u = FX[i] - mx, v = FY[i] - my, q = u * u + v * v; uu += u * u; uv += u * v; vv += v * v; ru += u * q / 2; rv += v * q / 2; rr += q / n; }
		const det = uu * vv - uv * uv;
		if (det < 1e-6 * uu * vv + 1e-9) return false;
		const cx = (ru * vv - rv * uv) / det, cy = (rv * uu - ru * uv) / det, r = Math.sqrt(cx * cx + cy * cy + rr), X = cx + mx, Y = cy + my;
		if (!(r < 4000)) return false;
		let run = 0, turn = 0, last = Math.atan2(FY[0] - Y, FX[0] - X), all = 0;
		for (let i = 0; i < n; i++) {
			const e = Math.hypot(FX[i] - X, FY[i] - Y) - r, a = Math.atan2(FY[i] - Y, FX[i] - X), d = Math.atan2(Math.sin(a - last), Math.cos(a - last));
			run = run * 0.75 + e * 0.25; all += e * e; turn += d; last = a;
			if (Math.abs(run) > tol * 1.6 || Math.abs(e) > 0.5) return false;
		}
		if (Math.sqrt(all / n) > Math.max(0.12, tol) || Math.abs(turn) < 0.15) return false;
		const k = Math.ceil(Math.abs(turn) / (Math.PI / 2) - 0.01), s = turn / k, h = 4 / 3 * Math.tan(s / 4), a0 = Math.atan2(FY[0] - Y, FX[0] - X);
		for (let i = 0; i < k; i++) {
			const a = a0 + i * s, b = a + s, end = i === k - 1;
			segs.push(1, X + r * (Math.cos(a) - h * Math.sin(a)), Y + r * (Math.sin(a) + h * Math.cos(a)), X + r * (Math.cos(b) + h * Math.sin(b)), Y + r * (Math.sin(b) - h * Math.cos(b)), end ? FX[n - 1] : X + r * Math.cos(b), end ? FY[n - 1] : Y + r * Math.sin(b));
		}
		return true;
	}
	function fitSpan(lo, hi, t1x, t1y, t2x, t2y, depth, tol, segs) {
		const ax = FX[lo], ay = FY[lo], bx = FX[hi], by = FY[hi], dx = bx - ax, dy = by - ay, chord = Math.hypot(dx, dy);
		const win = hi - lo < 9 ? 0 : hi - lo < 20 ? 1 : hi - lo < 40 ? 2 : 3;
		let split = (lo + hi) >> 1;
		const worst = () => {
			let most = 0;
			for (let i = lo + 1; i < hi; i++) {
				let s = 0, k = 0;
				for (let j = Math.max(lo + 1, i - win); j <= Math.min(hi - 1, i + win); j++) { s += OFF[j]; k++; }
				const e = Math.max(Math.abs(s / k), Math.abs(OFF[i]) / (win ? 3 : 1));
				if (e >= most) { most = e; split = i; }
			}
			return most;
		};
		for (let i = lo + 1; i < hi; i++) OFF[i] = chord > 1e-9 ? ((FX[i] - ax) * dy - (FY[i] - ay) * dx) / chord : Math.hypot(FX[i] - ax, FY[i] - ay);
		if (hi - lo < 2 || worst() <= tol * (depth ? 0.25 : 0.6)) { segs.push(0, 0, 0, 0, 0, bx, by); return; }
		U1[lo] = 0;
		for (let i = lo + 1; i <= hi; i++) U1[i] = U1[i - 1] + Math.hypot(FX[i] - FX[i - 1], FY[i] - FY[i - 1]);
		const all = U1[hi] || 1, tt = t1x * t2x + t1y * t2y;
		for (let i = lo + 1; i <= hi; i++) U1[i] /= all;
		let c1x = 0, c1y = 0, c2x = 0, c2y = 0, err = 0;
		const make = () => {
			let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
			for (let i = lo; i <= hi; i++) {
				const t = U1[i], s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t, k0 = s * s * s + b1, k1 = b2 + t * t * t, rx = FX[i] - (ax * k0 + bx * k1), ry = FY[i] - (ay * k0 + by * k1);
				c00 += b1 * b1; c01 += b1 * b2 * tt; c11 += b2 * b2; x0 += b1 * (t1x * rx + t1y * ry); x1 += b2 * (t2x * rx + t2y * ry);
			}
			const det = c00 * c11 - c01 * c01;
			let a1 = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0, a2 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
			if (a1 < chord * 1e-4 || a2 < chord * 1e-4 || a1 > chord * 3 || a2 > chord * 3) a1 = a2 = chord / 3;
			c1x = ax + t1x * a1; c1y = ay + t1y * a1; c2x = bx + t2x * a2; c2y = by + t2y * a2;
			for (let i = lo + 1; i < hi; i++) {
				const t = U1[i], s = 1 - t, qx = ax * s * s * s + 3 * c1x * s * s * t + 3 * c2x * s * t * t + bx * t * t * t, qy = ay * s * s * s + 3 * c1y * s * s * t + 3 * c2y * s * t * t + by * t * t * t;
				const wx = (c1x - ax) * s * s + 2 * (c2x - c1x) * s * t + (bx - c2x) * t * t, wy = (c1y - ay) * s * s + 2 * (c2y - c1y) * s * t + (by - c2y) * t * t, e = Math.hypot(FX[i] - qx, FY[i] - qy);
				OFF[i] = (FX[i] - qx) * wy - (FY[i] - qy) * wx < 0 ? -e : e;
			}
			err = worst() ** 2;
		};
		make();
		for (let pass = 0; pass < 4 && err > tol * tol && err <= 16 * tol * tol; pass++) {
			for (let i = lo + 1; i < hi; i++) {
				const t = U1[i], s = 1 - t;
				const qx = ax * s * s * s + 3 * c1x * s * s * t + 3 * c2x * s * t * t + bx * t * t * t - FX[i], qy = ay * s * s * s + 3 * c1y * s * s * t + 3 * c2y * s * t * t + by * t * t * t - FY[i];
				const d1x = 3 * ((c1x - ax) * s * s + 2 * (c2x - c1x) * s * t + (bx - c2x) * t * t), d1y = 3 * ((c1y - ay) * s * s + 2 * (c2y - c1y) * s * t + (by - c2y) * t * t);
				const den = d1x * d1x + d1y * d1y;
				if (den > 1e-12) U1[i] = clamp(t - (qx * d1x + qy * d1y) / den, 0, 1);
			}
			make();
		}
		if (err <= tol * tol || depth > 14) { segs.push(1, c1x, c1y, c2x, c2y, bx, by); return; }
		const i0 = Math.max(lo, split - 2), i1 = Math.min(hi, split + 2), cl = Math.hypot(FX[i0] - FX[i1], FY[i0] - FY[i1]) || 1, cx = (FX[i0] - FX[i1]) / cl, cy = (FY[i0] - FY[i1]) / cl;
		fitSpan(lo, split, t1x, t1y, cx, cy, depth + 1, tol, segs);
		fitSpan(split, hi, -cx, -cy, t2x, t2y, depth + 1, tol, segs);
	}
	function withSquares(chain) {
		const {P, n, loop, square} = chain;
		if (!square || !square.length) return {P, n, sure: null};
		const at = new Map(square.map(q => [loop ? q.after : q.after + 1, q])), Q = [], sure = [];
		for (let i = 0; i < n; i++) { const q = at.get(i); if (q) { sure.push({i: Q.length / 2, x: q.x, y: q.y}); Q.push(q.x, q.y); } Q.push(P[2 * i], P[2 * i + 1]); }
		return {P: Float64Array.from(Q), n: Q.length / 2, sure};
	}
	function fitLine(chain, cfg, tol, smooth) {
		const {P, n, sure} = withSquares(chain), closed = chain.loop, segs = [];
		if (n < 2) return {sx: P[0], sy: P[1], segs};
		const found = corners(P, n, closed, cfg, sure, cfg.cornerDeg + cfg.cornerLoose * (1 - chain.sharp)), wrap = i => closed ? (i % n + n) % n : i;
		if (!closed) { if (!found.length || found[0].i > 1) found.unshift({i: 0}); else found[0] = {i: 0}; if (found[found.length - 1].i < n - 2 || found.length < 2) found.push({i: n - 1}); else found[found.length - 1] = {i: n - 1}; for (const c of [found[0], found[found.length - 1]]) { c.x = P[2 * c.i]; c.y = P[2 * c.i + 1]; } }
		let Q = P;
		if (n >= 5) {
			const pinned = new Uint8Array(n);
			for (const c of found) pinned[c.i] = 1;
			if (found.some(c => c.x !== P[2 * c.i])) { Q = Float64Array.from(P); for (const c of found) { Q[2 * c.i] = c.x; Q[2 * c.i + 1] = c.y; } }
			for (let pass = 0; pass < Math.round(smooth * 2) * 2; pass++) {
				const k = pass & 1 ? -0.53 : 0.5, T = new Float64Array(2 * n);
				for (let i = 0; i < n; i++) {
					const x = Q[2 * i], y = Q[2 * i + 1];
					if (pinned[i]) { T[2 * i] = x; T[2 * i + 1] = y; continue; }
					const a = wrap(i - 1), b = wrap(i + 1);
					T[2 * i] = x + k * ((Q[2 * a] + Q[2 * b]) / 2 - x); T[2 * i + 1] = y + k * ((Q[2 * a + 1] + Q[2 * b + 1]) / 2 - y);
				}
				Q = T;
			}
		}
		if (FX.length < n + 4) { FX = new Float64Array(2 * n + 4); FY = new Float64Array(2 * n + 4); U1 = new Float64Array(2 * n + 4); OFF = new Float64Array(2 * n + 4); }
		const spans = found.length ? found : [{i: 0, x: Q[0], y: Q[1]}], count = closed ? spans.length : spans.length - 1, round = closed && !found.length;
		for (let s = 0; s < count; s++) {
			const a = spans[s], b = spans[(s + 1) % spans.length], to = closed && s === count - 1 ? b.i + n : b.i;
			let len = 0;
			const put = (x, y) => { FX[len] = x; FY[len++] = y; };
			put(a.x, a.y);
			for (let i = a.i + 1; i < to; i++) {
				const j = i % n, x = Q[2 * j], y = Q[2 * j + 1];
				if (!round && to - a.i > 4 && ((i < a.i + 4 && Math.hypot(x - a.x, y - a.y) < (a.worn || 0.9)) || (i > to - 4 && Math.hypot(x - b.x, y - b.y) < (b.worn || 0.9)))) continue;
				put(x, y);
			}
			put(b.x, b.y);
			const lead = (from, dir) => {
				let j = from, d = 0;
				while (d < 2 && j + dir >= 0 && j + dir < len) { d += Math.hypot(FX[j + dir] - FX[j], FY[j + dir] - FY[j]); j += dir; }
				const l = Math.hypot(FX[j] - FX[from], FY[j] - FY[from]) || 1;
				return [(FX[j] - FX[from]) / l, (FY[j] - FY[from]) / l];
			};
			let t1, t2;
			if (round) { const l = Math.hypot(Q[2] - Q[2 * n - 2], Q[3] - Q[2 * n - 1]) || 1; t1 = [(Q[2] - Q[2 * n - 2]) / l, (Q[3] - Q[2 * n - 1]) / l]; t2 = [-t1[0], -t1[1]]; }
			else { t1 = lead(0, 1); t2 = lead(len - 1, -1); }
			for (let pass = Math.round(clamp((len - 14) / 12, 0, 1) * cfg.calmRun) * 2; pass > 0; pass--) {
				const k = pass & 1 ? -0.53 : 0.5;
				let px = FX[0], py = FY[0];
				for (let i = 1; i < len - 1; i++) { const x = FX[i], y = FY[i]; FX[i] = x + k * ((px + FX[i + 1]) / 2 - x); FY[i] = y + k * ((py + FY[i + 1]) / 2 - y); px = x; py = y; }
			}
			if (!round && len > 14 && arcSpan(len, tol / 2, segs)) continue;
			fitSpan(0, len - 1, t1[0], t1[1], t2[0], t2[1], 0, tol, segs);
		}
		return {sx: spans[0].x, sy: spans[0].y, segs};
	}
	function roundOf(P, n, stepped = false) {
		if (n < 12) return null;
		let area = 0, cx = 0, cy = 0, xx = 0, xy = 0, yy = 0;
		for (let i = 0; i < n; i++) {
			const j = (i + 1) % n, ax = P[2 * i] - P[0], ay = P[2 * i + 1] - P[1], bx = P[2 * j] - P[0], by = P[2 * j + 1] - P[1], f = ax * by - bx * ay;
			area += f / 2; cx += (ax + bx) * f / 6; cy += (ay + by) * f / 6;
			xx += (ax * ax + ax * bx + bx * bx) * f / 12; yy += (ay * ay + ay * by + by * by) * f / 12; xy += (ax * by + 2 * ax * ay + 2 * bx * by + bx * ay) * f / 24;
		}
		if (Math.abs(area) < 12) return null;
		cx /= area; cy /= area; xx = xx / area - cx * cx; yy = yy / area - cy * cy; xy = xy / area - cx * cy; cx += P[0]; cy += P[1];
		const mean = (xx + yy) / 2, spread = Math.hypot((xx - yy) / 2, xy);
		let rx = 2 * Math.sqrt(mean + spread), ry = 2 * Math.sqrt(Math.max(0, mean - spread)), rot = 0.5 * Math.atan2(2 * xy, xx - yy);
		if (!(ry > 0)) return null;
		const scale = Math.sqrt(Math.abs(area) / (Math.PI * rx * ry));
		rx *= scale; ry *= scale;
		const circle = rx - ry < Math.max(0.15, 0.01 * rx);
		if (circle) { rx = ry = Math.sqrt(Math.abs(area) / Math.PI); rot = 0; }
		if (ry < 1.5) return null;
		const c = Math.cos(rot), s = Math.sin(rot);
		let sum = 0;
		for (let i = 0; i < n; i++) {
			const x = (P[2 * i] - cx) * c + (P[2 * i + 1] - cy) * s, y = (P[2 * i + 1] - cy) * c - (P[2 * i] - cx) * s, q = Math.hypot(x / rx, y / ry), d = (q - 1) * q / (Math.hypot(x / (rx * rx), y / (ry * ry)) || 1);
			if (Math.abs(d) > (stepped ? 0.85 : 0.45)) return null;
			sum += d * d;
		}
		if (Math.sqrt(sum / n) > (stepped ? 0.36 : 0.2)) return null;
		const dir = area > 0 ? 1 : -1, k = 0.5523, segs = [], at = (x, y) => [cx + x * c - y * s, cy + x * s + y * c];
		const on = t => [rx * Math.cos(t), ry * Math.sin(t)], along = t => [-rx * Math.sin(t) * dir * k, ry * Math.cos(t) * dir * k];
		for (let q = 0; q < 4; q++) {
			const t0 = dir * q * Math.PI / 2, t1 = dir * (q + 1) * Math.PI / 2, p0 = on(t0), p3 = on(t1), d0 = along(t0), d1 = along(t1);
			segs.push(1, ...at(p0[0] + d0[0], p0[1] + d0[1]), ...at(p3[0] - d1[0], p3[1] - d1[1]), ...at(p3[0], p3[1]));
		}
		const start = at(rx, 0);
		return {sx: start[0], sy: start[1], segs, prim: circle ? {kind: 'circle', cx, cy, r: rx} : {kind: 'ellipse', cx, cy, rx, ry, rot}};
	}

	const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1], FRAME = -2;
	function buildMap(lab, pic, mix, area) {
		const {L, U, V, O, w, h} = pic, {kind, L: PL, U: PU, V: PV, O: PO} = mix, W1 = w + 1, owner = new Int32Array(2 * W1 * (h + 1)).fill(-1), seen = new Uint8Array(w * h);
		const at = (x, y) => x < 0 || y < 0 || x >= w || y >= h ? FRAME : lab[y * w + x];
		const through = (x, y) => {
			const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x - 1, y), d = at(x, y), ad = a === d && a >= 0 && a !== b && a !== c, bc = b === c && b >= 0 && b !== a && b !== d;
			return ad && bc ? (area[a] < area[b] || (area[a] === area[b] && a < b) ? 1 : 2) : ad ? 1 : bc ? 2 : 0;
		};
		const corner = (x, y) => { const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x - 1, y), d = at(x, y); return (a !== b) + (c !== d) + (a !== c) + (b !== d) > 2 && !through(x, y); };
		const lack = (x, y, ox, oy, r, vl, vu, vv, vo, dd) => {
			const one = p => kind[p] ? clamp(((L[p] - PL[p]) * vl + (U[p] - PU[p]) * vu + (V[p] - PV[p]) * vv + (O[p] - PO[p]) * vo) / dd, 0, 1) : 0, p = y * w + x;
			return at(x + ox, y + oy) !== r ? one(p) / 2 : one(p) + (at(x + 2 * ox, y + 2 * oy) === r ? one(p + oy * w + ox) : 0);
		};
		const shift = (x, y, ox, oy) => {
			const p = y * w + x, q = p + oy * w + ox;
			if (!kind[p] && !kind[q]) return 0;
			const vl = PL[q] - PL[p], vu = PU[q] - PU[p], vv = PV[q] - PV[p], vo = PO[q] - PO[p], dd = vl * vl + vu * vu + vv * vv + vo * vo;
			return dd < 1e-4 ? 0 : clamp(lack(x + ox, y + oy, ox, oy, lab[q], -vl, -vu, -vv, -vo, dd) - lack(x, y, -ox, -oy, lab[p], vl, vu, vv, vo, dd), -0.95, 0.95);
		};
		const chains = [], rings = Array.from({length: area.length}, () => []);
		const crackId = (x, y, s) => s === 0 ? 2 * (y * W1 + x) + 1 : s === 1 ? 2 * (y * W1 + x + 1) : s === 2 ? 2 * ((y + 1) * W1 + x) + 1 : 2 * (y * W1 + x);
		const vx = (x, s) => s === 1 || s === 2 ? x + 1 : x, vy = (y, s) => s > 1 ? y + 1 : y;
		let X = new Int32Array(4096), Y = new Int32Array(4096), S = new Uint8Array(4096), m = 0;
		const walk = (x0, y0, s0, r) => {
			let x = x0, y = y0, s = s0;
			m = 0;
			do {
				if (m === X.length) { const nx = new Int32Array(m * 2), ny = new Int32Array(m * 2), ns = new Uint8Array(m * 2); nx.set(X); ny.set(Y); ns.set(S); X = nx; Y = ny; S = ns; }
				seen[y * w + x] |= 1 << s; X[m] = x; Y[m] = y; S[m++] = s;
				const ax = x + DX[s], ay = y + DY[s], t = (s + 3) & 3, bx = ax + DX[t], by = ay + DY[t], side = at(bx, by) === r;
				if (at(ax, ay) === r) { if (side) { x = bx; y = by; s = t; } else { x = ax; y = ay; } }
				else if (side && through(vx(ax, s), vy(ay, s)) === (s & 1 ? 1 : 2)) { x = bx; y = by; s = t; }
				else s = (s + 1) & 3;
			} while (x !== x0 || y !== y0 || s !== s0);
		};
		const chainAt = (i0, k, loop, r) => {
			const id0 = crackId(X[i0], Y[i0], S[i0]);
			if (owner[id0] >= 0) return [chains[owner[id0]], false];
			const s0 = S[i0], other = at(X[i0] + DX[(s0 + 3) & 3], Y[i0] + DY[(s0 + 3) & 3]), chain = {k, loop, r, other, frame: other === FRAME, P: null, n: 0, fit: null};
			if (chain.frame) {
				const c = [];
				for (let j = 0; j <= k; j++) { const i = (i0 + j) % m, was = (i0 + j + m - 1) % m; if (loop ? j < k && S[i] !== S[was] : !j || j === k || S[i] !== S[was]) c.push(vx(X[i], S[i]), vy(Y[i], S[i])); if (j < k) owner[crackId(X[i], Y[i], S[i])] = chains.length; }
				chain.P = Float64Array.from(c); chain.n = c.length / 2; chains.push(chain);
				return [chain, true];
			}
			chain.x = new Uint16Array(k); chain.y = new Uint16Array(k); chain.s = new Uint8Array(k); chain.d = new Float32Array(k);
			for (let j = 0; j < k; j++) {
				const i = (i0 + j) % m, x = X[i], y = Y[i], s = S[i], t = (s + 3) & 3;
				owner[crackId(x, y, s)] = chains.length; chain.x[j] = x; chain.y[j] = y; chain.s[j] = s; chain.d[j] = shift(x, y, DX[t], DY[t]);
			}
			if (!loop) { const e = (i0 + k) % m; chain.ends = [vy(Y[i0], S[i0]) * W1 + vx(X[i0], S[i0]), vy(Y[e], S[e]) * W1 + vx(X[e], S[e])]; }
			chains.push(chain);
			return [chain, true];
		};
		for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
			const r = lab[p];
			for (let s = 0; s < 4; s++) {
				if (seen[p] >> s & 1 || at(x + DX[(s + 3) & 3], y + DY[(s + 3) & 3]) === r) continue;
				walk(x, y, s, r);
				const ring = {parts: [], area: 0, x0: w, y0: h, x1: 0, y1: 0}, joints = [];
				for (let i = 0; i < m; i++) {
					const ax = vx(X[i], S[i]), ay = vy(Y[i], S[i]), j = (i + 1) % m;
					ring.area += (ax * vy(Y[j], S[j]) - vx(X[j], S[j]) * ay) / 2;
					if (ax < ring.x0) ring.x0 = ax;
					if (ax > ring.x1) ring.x1 = ax;
					if (ay < ring.y0) ring.y0 = ay;
					if (ay > ring.y1) ring.y1 = ay;
					if (corner(ax, ay)) joints.push(i);
				}
				if (!joints.length) ring.parts.push(chainAt(0, m, true, r));
				else for (let j = 0; j < joints.length; j++) ring.parts.push(chainAt(joints[j], (joints[(j + 1) % joints.length] - joints[j] + m) % m || m, false, r));
				rings[r].push(ring);
			}
		}
		settle(chains, pic, mix, mix.even > 0.3 ? 9 : 2);
		return {chains, rings, at};
	}

	function squares(chain, P) {
		const {k, loop, s: S} = chain, runs = [], out = [];
		for (let j = 0; j < k; j++) { const s = S[j], last = runs[runs.length - 1]; if (last && last.s === s) last.n++; else runs.push({s, from: j, n: 1}); }
		if (loop && runs.length > 1 && runs[0].s === runs[runs.length - 1].s) { const last = runs.pop(); runs[0].from = last.from; runs[0].n += last.n; }
		const c = runs.length, get = i => loop ? runs[(i + c) % c] : runs[i], spot = (r, j) => { j = (r.from + j) % k; return P[2 * (loop ? j : j + 1) + (r.s & 1 ? 0 : 1)]; };
		const level = (r, atEnd) => { const e = atEnd ? r.n - 3 : 0, a = spot(r, e), b = spot(r, e + 1), d = spot(r, e + 2); return Math.max(a, b, d) - Math.min(a, b, d) < 0.2; };
		const long = (r, atEnd) => r && r.n >= 3 && level(r, atEnd), turn = (a, b) => a && b ? (b.s - a.s + 4) & 3 : 0;
		for (let i = loop ? 0 : 1; c > 1 && i < c; i++) {
			const a = get(i - 1), b = get(i), la = long(a, true), lb = long(b, false);
			if (!(la && lb || (la && b.n < 3 && long(get(i + 1), false) && turn(a, b) === turn(b, get(i + 1))) || (lb && a.n < 3 && long(get(i - 2), true) && turn(a, b) === turn(get(i - 2), a)))) continue;
			const u = spot(a, Math.max(0, a.n - 2)), v = spot(b, Math.min(1, b.n - 1));
			out.push({after: b.from, x: a.s & 1 ? u : v, y: a.s & 1 ? v : u});
		}
		return out;
	}

	function settle(chains, pic, mix, passes) {
		const {L, U, V, O, w, h} = pic, {kind, L: PL, U: PU, V: PV, O: PO} = mix, n = w * h, W1 = w + 1, open = chains.filter(c => !c.frame), corner = new Map();
		for (const c of open) if (!c.loop) for (const v of c.ends) corner.set(v, [0, 0, 0, 0]);
		const place = c => {
			const {k, loop, x, y, s, d} = c, e = loop ? 0 : 1, P = c.P;
			for (let j = 0; j < k; j++) { const q = s[j], t = (q + 3) & 3, i = 2 * (j + e); P[i] = (q === 1 || q === 2 ? x[j] + 1 : x[j]) + DX[q] / 2 + DX[t] * d[j]; P[i + 1] = (q > 1 ? y[j] + 1 : y[j]) + DY[q] / 2 + DY[t] * d[j]; }
			if (!loop) for (const [v, i] of [[c.ends[0], 0], [c.ends[1], 2 * k + 2]]) { const t = corner.get(v); P[i] = v % W1 + (t[1] ? clamp(t[0] / t[1], -0.5, 0.5) : 0); P[i + 1] = (v / W1 | 0) + (t[3] ? clamp(t[2] / t[3], -0.5, 0.5) : 0); }
		};
		const placeAll = () => {
			for (const t of corner.values()) t.fill(0);
			for (const c of open) if (!c.loop) for (const [v, j] of [[c.ends[0], 0], [c.ends[1], c.k - 1]]) { const t = corner.get(v), q = (c.s[j] + 3) & 3; if (DX[q]) { t[0] += DX[q] * c.d[j]; t[1]++; } else { t[2] += DY[q] * c.d[j]; t[3]++; } }
			for (const c of open) { place(c); c.square = squares(c, c.P); }
		};
		for (const c of open) { c.n = c.loop ? c.k : c.k + 2; c.P = new Float64Array(2 * c.n); c.soft = false; let sharp = 0; for (let j = 0; j < c.k; j++) { const p = c.y[j] * w + c.x[j], t = (c.s[j] + 3) & 3, q = p + DX[t] + DY[t] * w; if (kind[p] || kind[q]) { c.soft = true; if ((PL[p] - PL[q]) ** 2 + (PU[p] - PU[q]) ** 2 + (PV[p] - PV[q]) ** 2 + (PO[p] - PO[q]) ** 2 > 0.01) sharp++; } } c.sharp = sharp / c.k; c.small = mix.small[c.y[0] * w + c.x[0]] === 2 || mix.small[(c.y[0] + DY[(c.s[0] + 3) & 3]) * w + c.x[0] + DX[(c.s[0] + 3) & 3]] === 2; }
		const soft = open.filter(c => c.soft);
		const left = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)], [RL, RU, RV, RO] = left;
		const poly = new Float64Array(16), give = (f, p, vl, vu, vv, vo) => { if (f) { RL[p] -= f * vl; RU[p] -= f * vu; RV[p] -= f * vv; RO[p] -= f * vo; } };
		for (let pass = 0; pass < passes; pass++) {
			placeAll();
			for (let p = 0; p < n; p++) if (kind[p]) { RL[p] = L[p] - PL[p]; RU[p] = U[p] - PU[p]; RV[p] = V[p] - PV[p]; RO[p] = O[p] - PO[p]; } else RL[p] = RU[p] = RV[p] = RO[p] = 0;
			for (const c of soft) {
				const {k, loop, P} = c, e = loop ? 0 : 1, pins = c.square.length ? new Map(c.square.map(q => [q.after, q])) : null;
				for (let j = 0; j <= (loop ? k - 1 : k); j++) {
					const a = loop ? (j + k - 1) % k : j - 1, b = j, i = b < k ? b : a, x = c.x[i], y = c.y[i], s = c.s[i], X0 = (b < k ? s === 1 || s === 2 : s === 0 || s === 1) ? x + 1 : x, Y0 = (b < k ? s > 1 : s === 1 || s === 2) ? y + 1 : y;
					let m = 0;
					const put = (u, v) => { poly[m++] = u - X0; poly[m++] = v - Y0; };
					const mid = q => { const t = c.s[q]; put((t === 1 || t === 2 ? c.x[q] + 1 : c.x[q]) + DX[t] / 2, (t > 1 ? c.y[q] + 1 : c.y[q]) + DY[t] / 2); };
					if (a >= 0) put(P[2 * (a + e)], P[2 * (a + e) + 1]); else put(P[0], P[1]);
					const pin = pins && a >= 0 && b < k && pins.get(b);
					if (pin) put(pin.x, pin.y);
					if (b < k) { put(P[2 * (b + e)], P[2 * (b + e) + 1]); mid(b); } else put(P[2 * k + 2], P[2 * k + 3]);
					put(X0, Y0);
					if (a >= 0) mid(a);
					const from = y * w + x, t = (s + 3) & 3, to = from + DX[t] + DY[t] * w, vl = PL[from] - PL[to], vu = PU[from] - PU[to], vv = PV[from] - PV[to], vo = PO[from] - PO[to];
					share(poly, m);
					if (X0 > 0 && Y0 > 0) give(corner4[0], (Y0 - 1) * w + X0 - 1, vl, vu, vv, vo);
					if (X0 < w && Y0 > 0) give(corner4[1], (Y0 - 1) * w + X0, vl, vu, vv, vo);
					if (X0 > 0 && Y0 < h) give(corner4[2], Y0 * w + X0 - 1, vl, vu, vv, vo);
					if (X0 < w && Y0 < h) give(corner4[3], Y0 * w + X0, vl, vu, vv, vo);
				}
			}
			for (const c of soft) if (pass < 5 || c.small) for (let j = 0; j < c.k; j++) {
				const p = c.y[j] * w + c.x[j], t = (c.s[j] + 3) & 3, q = p + DX[t] + DY[t] * w;
				if (!kind[p] && !kind[q]) continue;
				const vl = PL[p] - PL[q], vu = PU[p] - PU[q], vv = PV[p] - PV[q], vo = PO[p] - PO[q], dd = vl * vl + vu * vu + vv * vv + vo * vo;
				if (dd < 1e-3) continue;
				const e = ((RL[p] + RL[q]) * vl + (RU[p] + RU[q]) * vu + (RV[p] + RV[q]) * vv + (RO[p] + RO[q]) * vo) / dd;
				c.d[j] = clamp(c.d[j] + (c.small ? clamp(0.8 * e, -0.4, 0.4) : clamp(0.5 * e, -0.3, 0.3)), -0.95, 0.95);
			}
		}
		placeAll();
	}
	const corner4 = new Float64Array(4);
	function share(poly, m) {
		let q0 = 0, q1 = 0, q2 = 0, q3 = 0;
		for (let i = 0; i < m; i += 2) {
			let ax = poly[i], ay = poly[i + 1];
			const bx = poly[(i + 2) % m], by = poly[(i + 3) % m], tx = ax * bx < 0 ? ax / (ax - bx) : 2, ty = ay * by < 0 ? ay / (ay - by) : 2;
			for (let k = 0; k < 3; k++) {
				const t = k === 2 ? 1 : k ? Math.max(tx, ty) : Math.min(tx, ty);
				if (t > 1) continue;
				const cx = poly[i] + (bx - poly[i]) * t, cy = poly[i + 1] + (by - poly[i + 1]) * t, f = (ax * cy - cx * ay) / 2;
				if (f) { if (ax + cx < 0) { if (ay + cy < 0) q0 += f; else q2 += f; } else if (ay + cy < 0) q1 += f; else q3 += f; }
				ax = cx; ay = cy;
			}
		}
		corner4[0] = q0; corner4[1] = q1; corner4[2] = q2; corner4[3] = q3;
	}

	function centerLines(r, pix, from, to, lab, pic, mix, cfg, flat = false) {
		const {w, h, L, U, V, O} = pic, {kind, L: PL, U: PU, V: PV, O: PO} = mix;
		let x0 = w, y0 = h, x1 = 0, y1 = 0;
		for (let i = from; i < to; i++) { const x = pix[i] % w, y = pix[i] / w | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
		x0 -= 2; y0 -= 2;
		const W = x1 - x0 + 3, H = y1 - y0 + 3, on = new Uint8Array(W * H), cover = new Float32Array(W * H), act = [];
		for (let i = from; i < to; i++) { const q = ((pix[i] / w | 0) - y0) * W + pix[i] % w - x0; on[q] = 1; cover[q] = 1; act.push(q); }
		const near = [-1, 1, -W, W, -W - 1, 1 - W, W - 1, W + 1], at = q => { const x = q % W + x0, y = (q / W | 0) + y0; return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x; };
		const mean = [0, 0, 0, 0];
		for (const q of act) { const p = at(q); mean[0] += PL[p]; mean[1] += PU[p]; mean[2] += PV[p]; mean[3] += PO[p]; }
		for (let c = 0; c < 4; c++) mean[c] /= act.length;
		const share = (p, g) => { const a = mean[0] - PL[g], b = mean[1] - PU[g], c = mean[2] - PV[g], d = mean[3] - PO[g], s = a * a + b * b + c * c + d * d; return s < 1e-4 ? 1 : clamp(((L[p] - PL[g]) * a + (U[p] - PU[g]) * b + (V[p] - PV[g]) * c + (O[p] - PO[g]) * d) / s, 0, 1); };
		for (const q of act) for (const d of near) {
			const e = q + d, p = at(e);
			if (on[e] || p < 0) continue;
			if (!cover[e] && kind[p]) cover[e] = share(p, p);
			if (kind[at(q)] && cover[q] === 1) cover[q] = Math.max(0.05, share(at(q), p));
		}
		thin(on, act, W);
		const line = walk(on, act, W), out = [];
		for (const {path, closed, tails} of line) {
			const n = path.length, P = new Float64Array(2 * n), wide = [];
			for (let i = 0; i < n; i++) {
				const get = j => path[closed ? (j % n + n) % n : clamp(j, 0, n - 1)], a = get(i - 2), b = get(i + 2), dx = b % W - a % W, dy = (b / W | 0) - (a / W | 0), l = Math.hypot(dx, dy) || 1, cx = path[i] % W, cy = path[i] / W | 0;
				const flatways = Math.abs(dx) >= Math.abs(dy), s = flatways ? W : 1, room = flatways ? cy : cx, end = flatways ? H - 1 : W - 1;
				let sum = cover[path[i]], mid = 0;
				for (const d of [1, -1]) for (let t = d, last = sum; Math.abs(t) < cfg.lineMost * 1.5 && room + t >= 0 && room + t <= end; t += d) { const c = cover[path[i] + t * s]; if (c < 0.02 || (c > last + 0.1 && last < 0.7)) break; last = c; sum += c; mid += c * t; }
				mid /= sum;
				wide.push(sum * (flatways ? Math.abs(dx) : Math.abs(dy)) / l);
				P[2 * i] = cx + x0 + 0.5 + (flatways ? 0 : mid); P[2 * i + 1] = cy + y0 + 0.5 + (flatways ? mid : 0);
			}
			const inner = !closed && n > 6 ? wide.slice(2, n - 2) : wide, sorted = inner.slice().sort((a, b) => a - b), width = sorted[sorted.length >> 1], even = sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)];
			let length = 0;
			for (let i = closed ? 0 : 1; i < n; i++) { const j = (i + n - 1) % n; length += Math.hypot(P[2 * i] - P[2 * j], P[2 * i + 1] - P[2 * j + 1]); }
			if (!closed && n > 2) for (const [end, i, s] of [[tails[0], 0, 1], [tails[1], n - 1, -1]]) {
				if (!end) continue;
				const a = n > 9 ? i + 2 * s : i, j = n > 9 ? i + 7 * s : i + (n - 1) * s, dx = P[2 * a] - P[2 * j], dy = P[2 * a + 1] - P[2 * j + 1], l = Math.hypot(dx, dy) || 1, k = reach(cover, W, H, P[2 * a] - x0 - 0.5, P[2 * a + 1] - y0 - 0.5, dx / l, dy / l, width) - (flat ? 0 : width / 2), ex = P[2 * a] + dx / l * k, ey = P[2 * a + 1] + dy / l * k;
				length += Math.hypot(ex - P[2 * i], ey - P[2 * i + 1]) * Math.sign((ex - P[2 * i]) * dx + (ey - P[2 * i + 1]) * dy);
				if (n > 9) { P[2 * i + 2 * s] = (P[2 * a] + ex) / 2; P[2 * i + 2 * s + 1] = (P[2 * a + 1] + ey) / 2; }
				P[2 * i] = ex; P[2 * i + 1] = ey;
			}
			out.push({P, n, loop: closed, r, sharp: 1, square: [], width, even, length, flat});
		}
		return out;
	}
	function reach(cover, W, H, x, y, dx, dy, width) {
		let s = 0;
		for (let t = 0.25, last = 1; t < 9; t += 0.5) {
			let held = 0;
			for (let v = -width / 2 - 1; v <= width / 2 + 1; v += 0.5) {
				const px = x + dx * t - dy * v, py = y + dy * t + dx * v, u = Math.floor(px), q = Math.floor(py), f = px - u, g = py - q, k = q * W + u;
				if (u >= 0 && q >= 0 && u < W - 1 && q < H - 1) held += ((cover[k] * (1 - f) + cover[k + 1] * f) * (1 - g) + (cover[k + W] * (1 - f) + cover[k + W + 1] * f) * g) / 2;
			}
			held = Math.min(1, held / width);
			if (held < 0.08 || held > last + 0.3) break;
			s += held / 2; last = held;
		}
		return s;
	}
	function thin(on, act, W) {
		let list = act.slice();
		const gone = [];
		const around = q => { const p2 = on[q - W], p3 = on[q - W + 1], p4 = on[q + 1], p5 = on[q + W + 1], p6 = on[q + W], p7 = on[q + W - 1], p8 = on[q - 1], p9 = on[q - W - 1]; return [p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9, (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2), p2, p4, p6, p8]; };
		for (let changed = 1; changed;) {
			changed = 0;
			for (let pass = 0; pass < 2; pass++) {
				gone.length = 0;
				list = list.filter(q => { const [B, T, a, b, c, d] = around(q); if (B >= 2 && B <= 6 && T === 1 && !(pass ? a * b * d || a * c * d : a * b * c || b * c * d)) { gone.push(q); return false; } return true; });
				for (const q of gone) on[q] = 0;
				changed += gone.length;
			}
		}
		for (const q of list) {
			const n = on[q - W], e = on[q + 1], s = on[q + W], v = on[q - 1];
			if ((n && e && !s && !v && !on[q + W - 1]) || (e && s && !v && !n && !on[q - W - 1]) || (s && v && !n && !e && !on[q - W + 1]) || (v && n && !e && !s && !on[q + W + 1])) on[q] = 0;
		}
	}
	function walk(on, act, W) {
		const DIR = [1, W, -1, -W, W + 1, 1 - W, W - 1, -W - 1], VX = [1, 0, -1, 0, 1, 1, -1, -1], VY = [0, 1, 0, -1, 1, -1, 1, -1], out = [], live = act.filter(q => on[q]);
		const deg = q => { let k = 0; for (const d of DIR) if (on[q + d]) k++; return k; };
		const go = start => {
			const path = [start];
			on[start] = 2;
			let cur = start, px = 0, py = 0;
			for (;;) {
				let next = -1, most = -Infinity, nk = 0;
				for (let k = 0; k < 8; k++) { if (on[cur + DIR[k]] !== 1) continue; const s = (k < 4 ? 0.5 : 0) + (VX[k] * px + VY[k] * py) / (k < 4 ? 1 : 1.414); if (s > most) { most = s; next = cur + DIR[k]; nk = k; } }
				if (next < 0) break;
				px = px / 2 + VX[nk]; py = py / 2 + VY[nk]; on[next] = 2; path.push(next); cur = next;
			}
			return path;
		};
		const beside = (q, skip) => { for (const d of DIR) if (on[q + d] === 2 && !skip.includes(q + d)) return q + d; return -1; };
		const ends = live.filter(q => deg(q) === 1);
		for (const q of [...ends, ...live]) {
			if (on[q] !== 1) continue;
			const tail = deg(q) === 1, before = tail ? -1 : beside(q, []), path = go(q), last = path[path.length - 1], after = beside(last, path.slice(-3));
			const closed = !tail && path.length > 5 && DIR.includes(path[0] - last);
			if (!closed) { if (before >= 0) path.unshift(before); if (after >= 0) path.push(after); }
			if (path.length > 1 || live.length === 1) out.push({path, closed, tails: [before < 0, after < 0]});
		}
		return out;
	}
	function pathWriter(ox, oy, scale, plain) {
		let d = '', x = 0, y = 0, last = '', points = 0;
		const R = (v, o) => Math.round((v - o) * scale);
		const put = (cmd, vals) => { let s = cmd === last ? '' : cmd; for (let i = 0; i < vals.length; i++) s += vals[i] < 0 || (!i && cmd !== last) ? vals[i] : ' ' + vals[i]; d += s; last = cmd; points++; };
		return {
			move(px, py) { x = R(px, ox); y = R(py, oy); last = ''; put('M', [x, y]); last = ''; },
			line(px, py) { const ex = R(px, ox), ey = R(py, oy), dx = ex - x, dy = ey - y; if (!dx && !dy) return; if (!dy && !plain) put('h', [dx]); else if (!dx && !plain) put('v', [dy]); else put('l', [dx, dy]); x = ex; y = ey; },
			curve(ax, ay, bx, by, px, py) { const ex = R(px, ox), ey = R(py, oy), v = [R(ax, ox) - x, R(ay, oy) - y, R(bx, ox) - x, R(by, oy) - y, ex - x, ey - y]; if (v.some(Boolean)) put('c', v); x = ex; y = ey; },
			close() { d += 'z'; last = ''; },
			text: () => d,
			points: () => points,
		};
	}
	const endOf = (chain, fwd) => fwd ? [chain.sx, chain.sy] : [chain.segs[chain.segs.length - 2], chain.segs[chain.segs.length - 1]];
	function run(chain, fwd, pen) {
		const s = chain.segs;
		if (fwd) for (let i = 0; i < s.length; i += 7) { if (s[i]) pen.curve(s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5], s[i + 6]); else pen.line(s[i + 5], s[i + 6]); }
		else for (let i = s.length - 7; i >= 0; i -= 7) {
			const ex = i ? s[i - 2] : chain.sx, ey = i ? s[i - 1] : chain.sy;
			if (s[i]) pen.curve(s[i + 3], s[i + 4], s[i + 1], s[i + 2], ex, ey); else pen.line(ex, ey);
		}
	}
	function sample(chain) {
		const pts = [[chain.sx, chain.sy, 0]], s = chain.segs;
		let x = chain.sx, y = chain.sy;
		for (let i = 0; i < s.length && pts.length < 4096; i += 7) {
			if (s[i]) for (let k = 1; k <= 6; k++) { const t = k / 6, u = 1 - t; pts.push([x * u * u * u + 3 * s[i + 1] * u * u * t + 3 * s[i + 3] * u * t * t + s[i + 5] * t * t * t, y * u * u * u + 3 * s[i + 2] * u * u * t + 3 * s[i + 4] * u * t * t + s[i + 6] * t * t * t, 0]); }
			else pts.push([s[i + 5], s[i + 6], 0]);
			x = s[i + 5]; y = s[i + 6];
		}
		return pts;
	}

	function pile() {
		const all = [], last = new Map(), apart = (a, b) => a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1];
		return {
			all,
			add(d, attrs, box, single = false) {
				const i = last.get(attrs);
				let free = !single && i != null && all.length - i < 400;
				for (let j = free ? i + 1 : 0; free && j < all.length; j++) free = apart(all[j].box, box);
				if (!free) { last.set(attrs, all.length); all.push({d, attrs, box}); return; }
				const e = all[i], b = e.box;
				e.d += d; e.box = [Math.min(b[0], box[0]), Math.min(b[1], box[1]), Math.max(b[2], box[2]), Math.max(b[3], box[3])];
			},
			put(tag, box) { all.push({tag, box}); },
			text: () => all.map(e => e.tag || `<path d="${e.d}" ${e.attrs}/>`).join(''),
		};
	}

	function makePaint(pic, mix, cfg, regionPixels, name) {
		const {w} = pic, {kind} = mix, P = [mix.L, mix.U, mix.V, mix.O], defs = [], B = mix.even > 0.3 ? 2 * cfg.stops - 2 : cfg.stops - 1, most = cfg.samples;
		const X = new Float64Array(most), Y = new Float64Array(most), C = P.map(() => new Float64Array(most)), T = new Float64Array(most);
		const dg = new Float64Array(B + 1), up = new Float64Array(B + 1);
		let n = 0, all = 0;
		const N4 = 4 * (B + 1), rhs = new Float64Array(N4), sol = new Float64Array(N4), piv = new Float64Array(B + 1), D4 = new Float64Array(4 * most);
		let lo = 0, hi = 0, power = 0;
		const ramp = () => {
			if (!(hi - lo > 1e-9)) return -1;
			dg.fill(1e-3); up.fill(0); rhs.fill(0);
			const k = B / (hi - lo);
			for (let i = 0, d = 0; i < n; i++, d += 4) {
				const u = (T[i] - lo) * k, j = Math.min(B - 1, u | 0), f = u - j, e = 1 - f, o = 4 * j, c0 = D4[d], c1 = D4[d + 1], c2 = D4[d + 2], c3 = D4[d + 3];
				dg[j] += e * e; dg[j + 1] += f * f; up[j] += e * f;
				rhs[o] += e * c0; rhs[o + 1] += e * c1; rhs[o + 2] += e * c2; rhs[o + 3] += e * c3;
				rhs[o + 4] += f * c0; rhs[o + 5] += f * c1; rhs[o + 6] += f * c2; rhs[o + 7] += f * c3;
			}
			const s = cfg.hold * n / B;
			for (let j = 0; j < B; j++) { dg[j] += s; dg[j + 1] += s; up[j] -= s; }
			piv.set(dg); sol.set(rhs);
			for (let j = 1, o = 4; j <= B; j++, o += 4) { const f = up[j - 1] / piv[j - 1]; piv[j] -= f * up[j - 1]; for (let c = o; c < o + 4; c++) sol[c] -= f * sol[c - 4]; }
			let rss = power;
			for (let j = B, o = 4 * B; j >= 0; j--, o -= 4) for (let c = o; c < o + 4; c++) {
				const v = sol[c] = (sol[c] - (j < B ? up[j] * sol[c + 4] : 0)) / piv[j];
				rss -= v * rhs[c] + 1e-3 * v * v + (j < B ? s * (sol[c + 4] - v) ** 2 : 0);
			}
			return Math.max(0, rss);
		};
		const kept = () => ({lo, hi, stops: Array.from({length: B + 1}, (_, j) => Array.from(sol.subarray(4 * j, 4 * j + 4)))});
		const alongLine = (mx, my, a) => {
			const c = Math.cos(a), d = Math.sin(a);
			lo = Infinity; hi = -Infinity;
			for (let i = 0; i < n; i++) { const t = T[i] = (X[i] - mx) * c + (Y[i] - my) * d; if (t < lo) lo = t; if (t > hi) hi = t; }
			return ramp();
		};
		const around = (x0, y0, k, a) => {
			const c = Math.cos(a), d = Math.sin(a);
			lo = Infinity; hi = -Infinity;
			for (let i = 0; i < n; i++) { const x = X[i] - x0, y = Y[i] - y0, g = (x * c + y * d) * k, h = y * c - x * d, t = T[i] = Math.sqrt(g * g + h * h); if (t < lo) lo = t; if (t > hi) hi = t; }
			return ramp();
		};
		const ready = () => { power = 0; for (let i = 0, d = 0; i < n; i++) for (let c = 0; c < 4; c++, d++) { const v = D4[d] = C[c][i]; power += v * v; } };
		const take = (from, to, pix, most) => {
			const step = Math.max(1, (to - from) / most), n0 = n;
			let seen = 0;
			for (let i = from; i < to && n - n0 < most; i += step) { const p = pix[i | 0]; seen++; if (kind[p] === MIX) continue; X[n] = p % w + 0.5; Y[n] = (p / w | 0) + 0.5; for (let c = 0; c < 4; c++) C[c][n] = P[c][p]; n++; }
			all += seen ? (to - from) * (n - n0) / seen : 0;
		};
		const samples = rs => {
			n = 0; all = 0;
			const parts = rs.map(regionPixels), sum = parts.reduce((s, [a, b]) => s + b - a, 0);
			if (parts.length * 4 < most) for (const [a, b, pix] of parts) take(a, b, pix, Math.min(most - n, Math.ceil((b - a) * Math.min(1, (most - parts.length) / sum))));
			else {
				let at = 0, seen = 0, step = Math.max(1, sum / most);
				for (const [a, b, pix] of parts) { for (; at < b - a && n < most; at += step) { const p = pix[a + at | 0]; seen++; if (kind[p] === MIX) continue; X[n] = p % w + 0.5; Y[n] = (p / w | 0) + 0.5; for (let c = 0; c < 4; c++) C[c][n] = P[c][p]; n++; } at -= b - a; }
				all = sum * n / (seen || 1);
			}
			if (!n) { const [a, b, pix] = parts[0]; for (let i = a; i < b && n < most; i++) { const p = pix[i]; for (let c = 0; c < 4; c++) C[c][n] = P[c][p]; n++; } }
			all = Math.max(1, all);
		};
		const sheet = (mx, my, reach, mean) => {
			const A = Array.from({length: 6}, () => new Float64Array(10)), b = new Float64Array(6);
			for (let i = 0; i < n; i++) {
				const x = (X[i] - mx) / reach, y = (Y[i] - my) / reach;
				b[0] = 1; b[1] = x; b[2] = y; b[3] = x * x; b[4] = x * y; b[5] = y * y;
				for (let r = 0; r < 6; r++) { for (let c = r; c < 6; c++) A[r][c] += b[r] * b[c]; for (let c = 0; c < 4; c++) A[r][6 + c] += b[r] * (C[c][i] - mean[c]); }
			}
			for (let r = 0; r < 6; r++) { A[r][r] += 1e-4 * n; for (let c = 0; c < r; c++) A[r][c] = A[c][r]; }
			for (let k = 0; k < 6; k++) for (let r = 0; r < 6; r++) if (r !== k) { const f = A[r][k] / A[k][k]; for (let c = k; c < 10; c++) A[r][c] -= f * A[k][c]; }
			return A.map((row, r) => [6, 7, 8, 9].map(c => row[c] / row[r]));
		};
		const linear = (mx, my, s, mean) => {
			const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
			let sxx = 0, sxy = 0, syy = 0;
			const cx = [0, 0, 0, 0], cy = [0, 0, 0, 0];
			for (let i = 0; i < n; i++) { const x = X[i] - mx, y = Y[i] - my; sxx += x * x; sxy += x * y; syy += y * y; for (let c = 0; c < 4; c++) { const v = C[c][i] - mean[c]; cx[c] += x * v; cy[c] += y * v; } }
			const l1 = Math.sqrt(sxx) || 1, m12 = sxy / l1, l2 = Math.sqrt(Math.max(1e-9, syy - m12 * m12)), z1 = cx.map(v => v / l1), z2 = cy.map((v, c) => (v - m12 * z1[c]) / l2);
			const way = 0.5 * Math.atan2(2 * dot(z1, z2), dot(z1, z1) - dot(z2, z2)), w1 = Math.cos(way), w2 = Math.sin(way), gy = w2 / l2, gx = (w1 - m12 * gy) / l1;
			const hxx = 4 * dot(s[3], s[3]) + dot(s[4], s[4]), hyy = 4 * dot(s[5], s[5]) + dot(s[4], s[4]), hxy = 2 * dot(s[3], s[4]) + 2 * dot(s[4], s[5]);
			const go = (a, under = Infinity) => { const rss = alongLine(mx, my, a); return rss >= 0 && rss < under ? {rss, a, ...kept()} : null; };
			let best = go(Math.atan2(gy, gx));
			for (const a of [0.5 * Math.atan2(2 * hxy, hxx - hyy), 0, Math.PI / 2]) best = go(a, best ? best.rss * 1.02 : Infinity) || best;
			for (let step = 0.3; best && step > cfg.finest; step /= 2.2) for (const d of [-step, step]) best = go(best.a + d, best.rss * 0.985) || best;
			return best;
		};
		const round = (mx, my, reach, s) => {
			let e = [1, 0, 0, 0], v = 0;
			for (let c = 0; c < 4; c++) { const q = s.slice(3).reduce((t, row) => t + row[c] ** 2, 0); if (q > v) { v = q; e = [0, 0, 0, 0]; e[c] = 1; } }
			const q = s.map(row => row[0] * e[0] + row[1] * e[1] + row[2] * e[2] + row[3] * e[3]), det = 4 * q[3] * q[5] - q[4] ** 2;
			let cx = 0, cy = 0, k = 1, a = 0;
			if (det > 0.02 * (q[3] + q[5]) ** 2) {
				cx = (q[4] * q[2] - 2 * q[5] * q[1]) / det; cy = (q[4] * q[1] - 2 * q[3] * q[2]) / det;
				a = 0.5 * Math.atan2(q[4], q[3] - q[5]);
				const m = (q[3] + q[5]) / 2, d = Math.hypot((q[3] - q[5]) / 2, q[4] / 2);
				k = clamp(Math.sqrt(Math.abs((Math.abs(m) + d) / (Math.abs(m) - d || 1e-9))), 1, 6);
				const l = Math.hypot(cx, cy); if (l > 3) { cx *= 3 / l; cy *= 3 / l; }
			}
			const go = (z, under = Infinity) => { const x0 = mx + z[0] * reach, y0 = my + z[1] * reach, rss = around(x0, y0, z[2], z[3]); return rss >= 0 && rss < under ? {rss, z, x0, y0, ...kept()} : null; };
			let xx = 0, xy = 0, yy = 0;
			for (let i = 0; i < n; i++) { const x = X[i] - mx, y = Y[i] - my; xx += x * x; xy += x * y; yy += y * y; }
			const lean = Math.hypot((xx - yy) / 2, xy), shape = Math.sqrt(((xx + yy) / 2 + lean) / ((xx + yy) / 2 - lean || 1e-9)), short = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
			const starts = k > 1.15 ? [[cx, cy, k, a]] : [];
			if (shape > 1.15) starts.push([0, 0, Math.min(6, shape), short]);
			let best = go([cx, cy, 1, 0]);
			const better = (z, by) => { const f = go(z, best ? best.rss * by : Infinity); if (f) best = f; };
			for (const z of starts) better(z, 0.9);
			for (let step = 0.25; best && step > cfg.finest; step /= 1.8) for (let i = best.z[2] === 1 ? 1 : 3; i >= 0; i--) for (const d of [step, -step]) { const z = best.z.slice(); z[i] = i === 2 ? Math.max(1, z[2] * (1 + d)) : z[i] + d; better(z, 0.985); }
			return best;
		};
		const along = (g, mx, my) => {
			const c = Math.cos(g.z ? g.z[3] : g.a), d = Math.sin(g.z ? g.z[3] : g.a), k = B / (g.hi - g.lo);
			return g.z ? (x, y) => clamp((Math.hypot(((x - g.x0) * c + (y - g.y0) * d) * g.z[2], (y - g.y0) * c - (x - g.x0) * d) - g.lo) * k, 0, B) : (x, y) => clamp(((x - mx) * c + (y - my) * d - g.lo) * k, 0, B);
		};
		const rgb = v => { const r = v[0] + v[1] / CU, b = v[0] + v[2] / CV; return [r, (v[0] - 0.299 * r - 0.114 * b) / 0.587, b]; }, back = ([r, g, b]) => { const l = 0.299 * r + 0.587 * g + 0.114 * b; return [l, (r - l) * CU, (b - l) * CV, CO]; };
		const crossed = (line, ball, mx, my, mean, reach) => {
			const keep = C.map(v => v.slice(0, n));
			const without = g => {
				const at = along(g, mx, my);
				for (let i = 0; i < n; i++) { const u = at(X[i], Y[i]), j = Math.min(B - 1, u | 0), e = u - j, a = g.stops[j], b = g.stops[j + 1]; for (let q = 0; q < 4; q++) C[q][i] = keep[q][i] - a[q] * (1 - e) - b[q] * e + mean[q]; }
				ready();
			}, way = a => { const rss = alongLine(mx, my, a); return rss >= 0 ? {rss, a, ...kept()} : null; };
			let one = line, two = null;
			for (let pass = 0; pass < 3; pass++) {
				without(one);
				two = way(one.a + Math.PI / 2);
				if (!two) break;
				if (pass < 2) { without(two); one = way(line.a) || one; }
			}
			let light = ball && ball.rss < 5e-4 * n ? ball : null, wall = null;
			for (let pass = 0; light && pass < 4; pass++) {
				without(light);
				wall = linear(mx, my, sheet(mx, my, reach, mean), mean);
				if (!wall || wall.rss > 5e-5 * n) { wall = null; break; }
				without(wall);
				light = round(mx, my, reach, sheet(mx, my, reach, mean));
			}
			if (wall && light && light.rss < 1e-5 * n && (!two || light.rss < two.rss * 0.8)) { one = wall; two = light; }
			keep.forEach((v, c) => C[c].set(v));
			if (!two || mean[3] < CO * 0.97) return null;
			const m = rgb(mean);
			for (const s of [0.5, 0.4, 0.6, 0.3, 0.7]) {
				const under = one.stops.map(v => rgb(v).map((q, c) => m[c] + (q - m[c]) / (1 - s))), top = two.stops.map(v => rgb(v).map((q, c) => m[c] + (q - m[c]) / s)), k = (1 - s) / s;
				let fits = true;
				for (let c = 0; c < 3 && fits; c++) {
					const u = under.map(v => v[c]), o = top.map(v => v[c]), lo = Math.max(-Math.min(...u), (Math.max(...o) - 1) / k), hi = Math.min(1 - Math.max(...u), Math.min(...o) / k), d = clamp(0, Math.min(lo, hi), Math.max(lo, hi));
					if (lo > hi + 0.03) fits = false;
					for (const v of under) v[c] += d;
					for (const v of top) v[c] -= d * k;
				}
				if (fits) return {rss: two.rss, under: {...one, stops: under.map(back)}, top: {...two, stops: top.map(back)}, share: s};
			}
			return null;
		};
		const fade = (...rs) => {
			samples(rs);
			let mx = 0, my = 0, flat = 0, reach = 1;
			const mean = [0, 0, 0, 0];
			for (let i = 0; i < n; i++) { mx += X[i] / n; my += Y[i] / n; for (let c = 0; c < 4; c++) mean[c] += C[c][i] / n; }
			for (let i = 0; i < n; i++) { reach = Math.max(reach, Math.abs(X[i] - mx), Math.abs(Y[i] - my)); for (let c = 0; c < 4; c++) flat += (C[c][i] - mean[c]) ** 2; }
			const scale = all / n;
			if (n < 12 || !cfg.gradients || flat * scale < cfg.slope * cfg.limit) return {mean, cost: flat * scale};
			ready();
			const s = sheet(mx, my, reach, mean), line = linear(mx, my, s, mean), cl = line ? line.rss * scale + cfg.slope * cfg.limit : Infinity;
			const ball = Math.min(cl, flat * scale) > cfg.bowl * cfg.limit ? round(mx, my, reach, s) : null, cr = ball ? ball.rss * scale + cfg.bowl * cfg.limit : Infinity;
			if (Math.min(cl, cr) >= flat * scale) return {mean, cost: flat * scale};
			const over = !cfg.trial && line && Math.min(cl, cr) > cfg.cross * cfg.limit && n >= 60 ? crossed(line, ball, mx, my, mean, reach) : null;
			if (over && over.rss * scale + cfg.cross * cfg.limit < Math.min(cl, cr)) return {mean, cost: over.rss * scale + cfg.cross * cfg.limit, line: over.under, over: over.top, share: over.share, mx, my};
			return cl <= cr ? {mean, cost: cl, line, mx, my} : {mean, cost: cr, ball};
		};
		const num = v => String(Math.round(v * GRID) + 0), short = (v, d) => String(+v.toFixed(d)).replace(/^(-?)0\./, '$1.');
		const write = f => {
			if (f.over) { const under = write({...f, over: null, loose: 1}); return {...under, over: write({mean: f.mean, [f.over.z ? 'ball' : 'line']: f.over, mx: f.mx, my: f.my, loose: 1}).fill, share: f.share}; }
			const {hex, opacity} = colorOf(f.mean), g = f.line || f.ball;
			if (!g) return {hex, opacity, fill: hex};
			const keep = [0], near = (cfg.stopNear * Math.sqrt(cfg.limit) + 0.003) * (f.loose || 1);
			for (let k = 1, a = 0; k <= B; k++) {
				let ok = k < B;
				if (ok) for (let j = a + 1; j <= k && ok; j++) { const t = (j - a) / (k + 1 - a); ok = Math.hypot(...g.stops[j].map((v, c) => v - g.stops[a][c] * (1 - t) - g.stops[k + 1][c] * t)) < near; }
				if (!ok) { keep.push(k); a = k; }
			}
			const first = f.ball ? g.lo / g.hi : 0, stops = keep.map(k => { const o = first + (1 - first) * k / B; return `<stop${o > 0.0005 ? ` offset="${short(o, 3)}"` : ''} stop-color="${colorOf(g.stops[k]).hex}"${colorOf(g.stops[k]).opacity < 1 ? ` stop-opacity="${short(colorOf(g.stops[k]).opacity, 2)}"` : ''}/>`; }).join(''), id = name + defs.length.toString(36);
			if (f.line) {
				const c = Math.cos(g.a), d = Math.sin(g.a), at = (g.hi - g.lo) * GRID < 200 ? v => short(v * GRID, 2) : num;
				defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${at(f.mx + g.lo * c)}" y1="${at(f.my + g.lo * d)}" x2="${at(f.mx + g.hi * c)}" y2="${at(f.my + g.hi * d)}">${stops}</linearGradient>`);
			} else {
				const [, , k, a] = g.z, c = Math.cos(a), d = Math.sin(a);
				defs.push(k === 1 ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${num(g.x0)}" cy="${num(g.y0)}" r="${num(g.hi)}">${stops}</radialGradient>`
					: `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="${num(g.hi)}" gradientTransform="matrix(${[c / k, d / k, -d, c].map(v => short(v, 4)).join(' ')} ${num(g.x0)} ${num(g.y0)})">${stops}</radialGradient>`);
			}
			return {hex, opacity: 1, strength: opacity, fill: `url(#${id})`};
		};
		const tone = (f, x, y) => {
			if (!f.line && !f.ball) return f.mean;
			const at = g => {
				const u = along(g, f.mx, f.my)(x, y), k = Math.min(B - 1, u | 0), e = u - k;
				return g.stops[k].map((v, c) => v * (1 - e) + g.stops[k + 1][c] * e);
			}, one = at(f.line || f.ball);
			if (!f.over) return one;
			const two = at(f.over);
			return one.map((v, c) => v * (1 - f.share) + two[c] * f.share);
		};
		const off = (f, x, y, p) => { const t = tone(f, x, y); let s = 0; for (let c = 0; c < 4; c++) s += (P[c][p] - t[c]) ** 2; return s; };
		return {fade, write, defs, off, tone};
	}

	const LEVEL = {low: 0, medium: 1, high: 2, fine: 3, finest: 4}, KINDS = {auto: 'color', photo: 'color', logo: 'color', text: 'color', sketch: 'color', ink: 'bw'}, MODES = ['color', 'line-art', 'bw', 'coloring', 'poster', 'silhouette'];
	function settings(raw) {
		let asked = typeof raw.mode === 'string' ? raw.mode : 'color', detail = raw.detail;
		if (LEVEL[asked] != null) { detail = asked; asked = 'color'; }
		const mode = KINDS[asked] || (MODES.includes(asked) ? asked : 'color'), given = typeof detail === 'number' && Number.isFinite(detail) ? clamp(detail, 1, 5) - 1 : LEVEL[detail];
		const level = given ?? (KINDS[asked] ? raw.size === 'small' ? 0 : 1.8 : 2), step = 22 / 1.75 ** level / 255, at = list => { const i = Math.min(3, level | 0); return list[i] + (list[i + 1] - list[i]) * (level - i); };
		const colors = raw.colors == null || raw.colors === 'auto' ? 0 : clamp(Math.round(Number(raw.colors) || 16), 2, 64), color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim()) ? raw.color.trim().toLowerCase() : null;
		return {
			mode, colors: mode === 'poster' || mode === 'coloring' ? colors || 8 : mode === 'color' ? colors : 0, color, shapes: raw.shapes === false ? 0 : raw.shapes > 1 ? raw.shapes : Infinity, paper: raw.paper !== false,
			most: raw.maxSide === 0 ? 1e9 : at([0.2, 0.35, 0.6, 1.2, 2.4]), limit: step * step, own: 4, early: 0.15, start: 64, alike: 0.3, rise: 2.2, few: 0.02, slope: 30, cross: 60, dust: at([14, 5, 0, 0, 0]), bowl: 45, stops: 9, stopNear: 0.08, hold: 0.02, samples: 300, gradients: raw.gradients !== false && mode === 'color' && !colors, finest: 0.02, washFinest: 0.09, washSamples: 120, washLeast: 60, washSmall: 20, bandy: 1, washOff: 0.005, softest: 0.015, relax: 4,
			edge: 0.035, even: 0.003, sheet: 2.5, rough: 0.12, ramp: 0.75, stretch: 1.5, patch: 40, sheetGive: 2.2, sheetLean: 3, borrow: 6, letter: 400, hairs: 1, hairPiece: 1500, hairCount: 8, hairArea: 250, hairCalm: 80, hairHue: 0.3, hairRough: 0.009, hairFirst: 0.8, hairLeast: 3, hairRun: 4, hairBroad: 8, hairTrust: 1, hairKeen: 1.2, hairLarge: 160000, sketch: 1, sketchFull: at([2, 2, 2, 1.5, 1]), sketchRaw: at([0, 0, 0, 0.15, 0.3]), sketchBare: 0.5, sketchHue: 0.026, sketchRun: at([3, 3, 2, 2, 1]), sketchCalm: at([0.3, 0.3, 0.3, 0.15, 0]), sketchKeen: 1, sketchStain: 1.4, sketchFirst: at([1.2, 0.8, 0.5, 0.42, 0.35]), sketchFloor: at([0.02, 0.016, 0.012, 0.011, 0.01]), sketchTones: Math.round(at([4, 5, 7, 8, 8])), sketchLeast: at([10, 6, 3, 2, 1]), thin: 0.05, calmThin: 0.25,
			liftLight: 0.5, liftOpen: 0.2, liftHue: 1.12, liftFirst: 0.07, liftEye: 7, liftNoise: 3, liftSure: 0.16, liftLeast: 6, liftStain: 0.5, liftClean: 0.008, liftHeld: 0.65, liftHold: 0.003, liftBare: 0.4, liftPale: 0.7, liftStray: 2.5, liftRoom: 20, liftFrom: 0.18, liftTo: 0.8, chalk: 0.1, toned: 0.85, brown: 0.7, faint: 0.3,
			tolerance: at([0.3, 0.15, 0.09, 0.08, 0.07]), smooth: SMOOTH[raw.smoothing] ?? 0, small: 0.08, cornerLoose: 40, loose: 0.25, flow: 2, arm: 10, tip: 0.008, armGive: 0.03, calmRun: 4, armLeast: 3, spotMost: 0.5, cornerDeg: 45, cornerShort: 13, armBend: 0.05,
			quiet: 0.35, speck: 2.5, speckMost: 14, grainy: 2.8, grainMost: 10, calmest: at([1.6, 1.25, 1, 0.7, 0.45]), strokes: raw.strokes !== false, lineMost: 6, calmLine: 0.5, grid: 0, ...raw.tune,
		};
	}
	const SMOOTH = {none: 0, low: 0.5, medium: 1.5, high: 4};
	const straight = (P, n, loop) => { const segs = []; for (let i = 1; i < n + (loop ? 1 : 0); i++) segs.push(0, 0, 0, 0, 0, P[2 * (i % n)], P[2 * (i % n) + 1]); return {sx: P[0], sy: P[1], segs}; };

	function underside(P, n, loop, pen, rank, mine, at, half) {
		const first = loop ? 0 : 1, k = loop ? n : n - 2, QX = [], QY = [];
		const covered = (x, y) => { const r = at(Math.floor(x), Math.floor(y)); return r >= 0 && rank[r] >= mine; };
		for (let i = 0; i < k; i++) {
			const j = i + first, a = loop ? (j + n - 1) % n : j - 1, b = loop ? (j + 1) % n : j + 1, dx = P[2 * b] - P[2 * a], dy = P[2 * b + 1] - P[2 * a + 1], l = Math.hypot(dx, dy) || 1, ox = dy / l, oy = -dx / l, x = P[2 * j], y = P[2 * j + 1];
			let d = 1;
			while (d > 0.2 && !(covered(x + ox * (d + 0.2), y + oy * (d + 0.2)) && (!half || covered(x + ox * 2 * d, y + oy * 2 * d)))) d -= 0.35;
			d = Math.max(d, 0.1);
			QX.push(x + ox * d); QY.push(y + oy * d);
		}
		const free = (lo, hi) => {
			const h = loop ? hi % k : hi, dx = QX[h] - QX[lo], dy = QY[h] - QY[lo], l = Math.hypot(dx, dy);
			if (l < 0.3) return hi - lo < 4;
			const ox = dy / l, oy = -dx / l;
			for (let i = lo + 1; i < hi; i++) { const j = (loop ? i % k : i) + first; if ((QX[lo] - P[2 * j]) * ox + (QY[lo] - P[2 * j + 1]) * oy < 0.4) return false; }
			for (let t = 0.7; t < l; t += 0.7) { const x = QX[lo] + dx * t / l, y = QY[lo] + dy * t / l; if (!covered(x + ox * 0.35, y + oy * 0.35) || half && !covered(x + ox, y + oy)) return false; }
			return true;
		};
		const keep = [0], end = loop ? k : k - 1;
		for (let lo = 0; lo < end;) {
			let hi = lo + 1;
			for (let step = 1, miss = 0; hi < end && miss < 3 && hi - lo < 60; step++) { if (lo + step + 1 > end) break; if (free(lo, lo + step + 1)) { hi = lo + step + 1; miss = 0; } else miss++; }
			keep.push(hi); lo = hi;
		}
		if (loop) keep.pop();
		for (const i of keep) pen.to(QX[i], QY[i]);
	}
	function underRun(parts, under, i) {
		const Q = [], k = parts.length;
		let len = 0;
		for (; len < k && under[(i + len) % k]; len++) {
			const [{P, n}, fwd] = parts[(i + len) % k];
			for (let j = Q.length ? 1 : 0; j < n; j++) { const q = 2 * (fwd ? j : n - 1 - j); Q.push(P[q], P[q + 1]); }
		}
		return {Q, len};
	}

	function within(P, x, y) {
		let inside = false;
		for (let a = 0, b = P.length - 2; a < P.length; b = a, a += 2) if (P[a + 1] > y !== P[b + 1] > y && x < P[a] + (P[b] - P[a]) * (y - P[a + 1]) / (P[b + 1] - P[a + 1])) inside = !inside;
		return inside;
	}
	function once(rings) {
		if (rings.length < 2) return rings;
		const kept = [];
		for (const g of rings.slice().sort((a, b) => Math.abs(b.area) - Math.abs(a.area))) {
			const Q = underRun(g.parts, g.parts.map(() => true), 0).Q, over = g.area > 0 ? kept.filter(({g: o}) => g.x0 >= o.x0 && g.x1 <= o.x1 && g.y0 >= o.y0 && g.y1 <= o.y1) : [];
			let deep = over.length;
			for (let i = 2, step = 2 * Math.ceil(Q.length / 32); deep > 0 && i < Q.length; i += step) {
				const dx = Q[i] - Q[i - 2], dy = Q[i + 1] - Q[i - 1], l = (Math.hypot(dx, dy) || 1) * 4;
				deep = over.reduce((sum, o) => sum + (within(o.Q, Q[i] - dx / 2 - dy / l, Q[i + 1] - dy / 2 + dx / l) ? Math.sign(o.g.area) : 0), 0);
			}
			if (deep < 1) kept.push({g, Q});
		}
		return kept.map(o => o.g);
	}

	function boxOf({P, n, square, frame}, fit) {
		if (n < 12) return null;
		const s = fit.segs, ways = [];
		for (let i = 0, x = fit.sx, y = fit.sy; i < s.length; i += 7) { const dx = s[i + 5] - x, dy = s[i + 6] - y; if (!s[i]) ways.push([Math.hypot(dx, dy), Math.atan2(dy, dx)]); x = s[i + 5]; y = s[i + 6]; }
		ways.sort((a, b) => b[0] - a[0]);
		if (!ways.length || ways[0][0] < 3) return null;
		let rot = ways[0][1] - Math.round(ways[0][1] / (Math.PI / 2)) * Math.PI / 2;
		if (Math.abs(rot) < 0.006) rot = 0;
		const c = Math.cos(rot), d = Math.sin(rot), xs = new Float64Array(n), ys = new Float64Array(n);
		for (let i = 0; i < n; i++) { xs[i] = P[2 * i] * c + P[2 * i + 1] * d; ys[i] = P[2 * i + 1] * c - P[2 * i] * d; }
		const side = (v, dir) => { const a = v.slice().sort((p, q) => dir * (p - q)), e = a[Math.min(n - 1, 2)], near = a.filter(q => Math.abs(q - e) < 0.35); return near[near.length >> 1]; };
		const x0 = side(xs, 1), x1 = side(xs, -1), y0 = side(ys, 1), y1 = side(ys, -1), w = x1 - x0, h = y1 - y0, u = (x0 + x1) / 2, v = (y0 + y1) / 2, off = r => {
			let sum = 0, most = 0;
			for (let i = 0; i < n; i++) { const a = Math.abs(xs[i] - u) - w / 2 + r, b = Math.abs(ys[i] - v) - h / 2 + r, e = Math.abs(Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r); sum += e * e; most = Math.max(most, e); }
			return {rms: Math.sqrt(sum / n), most};
		};
		if (w < 2 || h < 2) return null;
		let r = 0, best = off(0);
		const cap = Math.min(w, h) / 2;
		if (!square.length || square.length < 4) for (let q = 0.5; q <= cap + 0.24; q += 0.25) { const e = off(Math.min(q, cap)); if (e.rms < best.rms * 0.98) { best = e; r = Math.min(q, cap); } }
		if (best.rms > 0.14 || best.most > (r ? 0.45 : 0.75)) return null;
		if (r > cap * 0.97) r = cap;
		return {kind: 'rect', cx: u * c - v * d, cy: u * d + v * c, w, h, r, rot};
	}

	function classes(lab, N, mix, w, h, cfg) {
		const n = w * h, size = new Float64Array(N), mean = [0, 1, 2, 3].map(() => new Float64Array(N)), P = [mix.L, mix.U, mix.V, mix.O], rim = new Int32Array(N), cls = new Int32Array(N);
		for (let p = 0; p < n; p++) { const r = lab[p], x = p % w; if (mix.kind[p] !== MIX) { size[r]++; for (let c = 0; c < 4; c++) mean[c][r] += P[c][p]; } if (!x || x === w - 1 || p < w || p >= n - w) rim[r]++; }
		for (let r = 0; r < N; r++) for (let c = 0; c < 4; c++) mean[c][r] /= size[r] || 1;
		const apart = (r, c) => mean.reduce((s, m, i) => s + (m[r] - c[i]) ** 2, 0), of = r => mean.map(m => m[r]);
		let fixed, bare = -1;
		if (cfg.colors) {
			const centers = [], least = new Float64Array(N).fill(Infinity);
			for (let pick = size.indexOf(Math.max(...size)); pick >= 0 && centers.length < cfg.colors;) {
				centers.push(of(pick));
				let most = 1e-4;
				pick = -1;
				for (let r = 0; r < N; r++) { least[r] = Math.min(least[r], apart(r, centers[centers.length - 1])); const s = least[r] * Math.sqrt(size[r]); if (s > most) { most = s; pick = r; } }
			}
			for (let pass = 0; pass < 8; pass++) {
				const sum = centers.map(() => [0, 0, 0, 0, 0]);
				for (let r = 0; r < N; r++) { let k = 0; for (let c = 1; c < centers.length; c++) if (apart(r, centers[c]) < apart(r, centers[k])) k = c; cls[r] = k; for (let c = 0; c < 4; c++) sum[k][c] += mean[c][r] * size[r]; sum[k][4] += size[r]; }
				sum.forEach((s, k) => { if (s[4]) centers[k] = s.slice(0, 4).map(v => v / s[4]); });
			}
			fixed = centers.map(colorOf);
		} else {
			const round = 2 * (w + h) - 4, clear = r => mean[3][r] < CO / 2;
			let ground = -1, seen = 0;
			for (let r = 0; r < N; r++) if (clear(r)) seen += rim[r]; else if (ground < 0 || rim[r] > rim[ground]) ground = r;
			const open = seen > round * 0.3 || rim[ground] < round * 0.3;
			const outline = cfg.mode === 'silhouette', light = open ? 1 : mean[0][ground], dark = light > 0.4 ? 1 : -1;
			const strength = r => clear(r) ? 0 : !outline ? (light - mean[0][r]) * dark : seen > round * 0.3 ? 1 : r === ground ? 0 : Math.sqrt(apart(r, of(ground)));
			const all = Array.from({length: N}, (_, r) => [strength(r), size[r]]).sort((a, b) => b[0] - a[0]), total = all.reduce((s, a) => s + (a[0] > 0.03 ? a[1] : 0), 0);
			let top = 0, sum = 0;
			for (const [v, s] of all) { top = v; sum += s; if (sum > total * 0.1) break; }
			const line = outline ? Math.min(0.12, top * 0.3) : Math.max(0.05, top * (cfg.mode === 'line-art' ? 0.35 : 0.48));
			const ink = [0, 0, 0, 0, 0];
			for (let r = 0; r < N; r++) { cls[r] = strength(r) > line ? 1 : 0; if (cls[r]) { for (let c = 0; c < 4; c++) ink[c] += mean[c][r] * size[r]; ink[4] += size[r]; } }
			const hex = cfg.color || (cfg.mode === 'bw' ? '#000000' : cfg.mode === 'silhouette' || !ink[4] ? '#121212' : colorOf(ink.slice(0, 4).map(v => v / ink[4])).hex);
			fixed = [{hex, opacity: 1}, {hex, opacity: 1}]; bare = 0;
		}
		const up = new Int32Array(N);
		for (let r = 0; r < N; r++) up[r] = r;
		const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; }, meet = (p, q) => { const a = find(lab[p]), b = find(lab[q]); if (a !== b && cls[lab[p]] === cls[lab[q]]) up[b] = a; };
		for (let p = 0; p < n; p++) { const x = p % w; if (x) meet(p, p - 1); if (p >= w) { meet(p, p - w); if (bare === 0 && cls[lab[p]]) { if (x) meet(p, p - w - 1); if (x < w - 1) meet(p, p - w + 1); } } }
		const name = new Int32Array(N).fill(-1), kinds = [];
		for (let p = 0; p < n; p++) { const r = find(lab[p]); if (name[r] < 0) { name[r] = kinds.length; kinds.push(cls[r]); } lab[p] = name[r]; }
		return {N: kinds.length, paints: kinds.map(k => fixed[k]), bare: kinds.map(k => k === bare)};
	}

	function makeSheet(pic, mix, lab, N, cfg, cls) {
		const {w, h} = pic, n = w * h, area = new Int32Array(N), off = new Int32Array(N + 1), pix = new Int32Array(n), out = pile(), shapes = [], hexes = new Set(), num = v => String(Math.round(v * GRID) + 0), short = v => String(v).replace(/^0/, '');
		for (let p = 0; p < n; p++) area[lab[p]]++;
		for (let r = 0; r < N; r++) off[r + 1] = off[r] + area[r];
		const cur = off.slice(0, N);
		for (let p = 0; p < n; p++) pix[cur[lab[p]]++] = p;
		const map = buildMap(lab, pic, mix, area), paint = makePaint(pic, mix, cfg, r => [off[r], off[r + 1], pix], gradientName(pic));
		const haze = new Float64Array(N), fine = new Int32Array(N);
		for (let p = 0; p < n; p++) if (mix.kind[p] !== MIX) { haze[lab[p]] += mix.O[p] / CO; fine[lab[p]]++; }
		for (let r = 0; r < N; r++) haze[r] = cls && cls.bare[r] ? 0 : cls && !cfg.colors ? 1 : fine[r] ? haze[r] / fine[r] : 1;
		const hidden = r => haze[r] < 0.03, sheer = r => haze[r] < 0.97, boxes = map.rings.map(R => { const o = R.find(g => g.area > 0); return (o.x1 - o.x0) * (o.y1 - o.y0); });
		const order = Array.from({length: N}, (_, r) => r).sort((a, b) => hidden(b) - hidden(a) || sheer(b) - sheer(a) || boxes[b] - boxes[a] || area[b] - area[a]), rank = new Int32Array(N);
		if (!cfg.paper && !hidden(order[0]) && boxes[order[0]] === n) haze[order[0]] = 0;
		order.forEach((r, i) => { rank[r] = i; });
		let bare = null, points = 0;
		if (haze.some(v => v < 0.97)) { bare = new Int32Array((w + 1) * (h + 1)); for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) { row += sheer(lab[y * w + x]) ? 1 : 0; bare[(y + 1) * (w + 1) + x + 1] = bare[y * (w + 1) + x + 1] + row; } }
		const bareIn = g => bare ? bare[g.y1 * (w + 1) + g.x1] - bare[g.y0 * (w + 1) + g.x1] - bare[g.y1 * (w + 1) + g.x0] + bare[g.y0 * (w + 1) + g.x0] : 0;
		const holes = new Uint8Array(N), sheetOf = r => { if (cls) return cls.paints[r].hex; const f = paint.fade(r); return f.line || f.ball || f.over ? null : colorOf(f.mean).hex; };
		const beyond = (g, r) => { const q = g.parts.map(([c]) => c.r === r ? c.other : c.r); return q.every(v => v === q[0]) ? q[0] : -1; }, ground = order[0], sheet = boxes[ground] === n && !sheer(ground) ? sheetOf(ground) : null;
		if (sheet) for (let r = 0; r < N; r++) if (r !== ground && !sheer(r) && map.rings[r].length > 1 && beyond(map.rings[r].find(g => g.area > 0), r) === ground)
			for (const g of map.rings[r]) { const q = g.area > 0 ? -1 : beyond(g, r); if (q >= 0 && rank[q] > rank[r] && !sheer(q) && beyond(map.rings[q].find(o => o.area > 0), q) === r && sheetOf(q) === sheet) holes[q] = 1; }
		const later = (c, r) => { const q = c.r === r ? c.other : c.r; return q >= 0 && rank[q] > rank[r] && !sheer(q) && !holes[q]; };
		const around = new Float64Array(N), broad = new Float64Array(N);
		for (const c of map.chains) { around[c.r] += c.n; if (c.other >= 0) around[c.other] += c.n; }
		for (let r = 0; r < N; r++) broad[r] = 2 * area[r] / (around[r] || 1);
		const slim = c => Math.min(broad[c.r] ?? 99, broad[c.other] ?? 99);
		const fitted = c => c.fit ||= c.frame ? straight(c.P, c.n, c.loop) : (c.loop && roundOf(c.P, c.n, c.sharp < 0.2)) || fitLine(c, cfg, Math.min(cfg.tolerance, cfg.small + c.n * 0.003, cfg.thin * slim(c)) + cfg.loose * (1 - c.sharp), Math.min(cfg.smooth, cfg.calmThin * slim(c)) + cfg.flow * (1 - c.sharp));
		const note = (hex, opacity, shape) => { hexes.add(hex); if (cfg.shapes && shape) shapes.push(opacity < 1 ? {...shape, ink: hex, opacity: Math.max(0.05, opacity)} : {...shape, ink: hex}); };
		const boxOfRegion = r => { const b = [w, h, 0, 0]; for (const g of map.rings[r]) { b[0] = Math.min(b[0], g.x0 - 2); b[1] = Math.min(b[1], g.y0 - 2); b[2] = Math.max(b[2], g.x1 + 2); b[3] = Math.max(b[3], g.y1 + 2); } return b; };
		const say = (tag, hex, opacity, shape, over, share, box) => { out.put(tag, box); if (over) out.put(tag.replace(/fill="[^"]*"/, `fill="${over}" fill-opacity="${short(share)}"`), box); note(hex, opacity, shape); };
		const outline = (rings, r, pen) => {
			for (const g of rings) {
				const k = g.parts.length, under = g.parts.map(([c]) => later(c, r)), start = Math.max(0, under.findIndex((u, i) => u !== under[(i + k - 1) % k]));
				let begun = false;
				pen.to = (x, y) => { if (begun) pen.line(x, y); else { pen.move(x, y); begun = true; } };
				for (let done = 0; done < k;) {
					const i = (start + done) % k, [c, fwd] = g.parts[i];
					if (!under[i]) { fitted(c); pen.to(...endOf(c.fit, fwd)); run(c.fit, fwd, pen); done++; continue; }
					const {Q, len} = underRun(g.parts, under, i), all = len === k, m = Q.length / 2;
					if (all && k > 1) Q.length -= 2;
					if (!all) pen.to(Q[0], Q[1]);
					underside(Q, Q.length / 2, all, pen, rank, rank[r] + (cfg.shapes ? 1 : 0), map.at, cfg.shapes);
					if (!all) pen.to(Q[2 * m - 2], Q[2 * m - 1]);
					done += len;
				}
				pen.close();
			}
			return pen;
		};
		const round = parts => { const {Q} = underRun(parts, parts.map(() => true), 0); return roundOf(Q, Q.length / 2 - 1, parts.some(([c]) => (c.r >= 0 && sheer(c.r)) || (c.other >= 0 && sheer(c.other))))?.prim; };
		const line = (l, hex, opacity, box) => {
			const fit = (l.loop && roundOf(l.P, l.n)) || fitLine(l, cfg, Math.max(0.15, cfg.tolerance), Math.max(cfg.calmLine, cfg.smooth)), pen = pathWriter(0, 0, GRID);
			pen.move(fit.sx, fit.sy); run(fit, true, pen);
			if (l.loop) pen.close();
			if (!fit.segs.length || l.width < 0.1) return;
			points += pen.points();
			out.add(pen.text(), `fill="none" stroke="${hex}" stroke-width="${num(l.width)}"${l.flat ? '' : ' stroke-linecap="round" stroke-linejoin="round"'}${opacity < 1 ? ` stroke-opacity="${short(opacity)}"` : ''}`, box, opacity < 1);
			note(hex, opacity, {recognized: 'ink', cut: true, cutWidth: l.width, pts: sample(fit)});
		};
		const asLines = (r, rings) => {
			const round = rings.reduce((s, g) => s + g.parts.reduce((t, [c]) => t + c.n, 0), 0);
			if (area[r] * 2 > round * cfg.lineMost * 0.75 || round < 24 || rings.some(g => g.parts.some(([c]) => c.frame || later(c, r) || Math.min(c.sharp, 0.5) < 0.5))) return null;
			const flat = rings.some(g => g.parts.some(([c]) => c.square && c.square.length > 1)), lines = centerLines(r, pix, off[r], off[r + 1], lab, pic, mix, cfg, flat), length = lines.reduce((s, l) => s + l.length, 0);
			let true_ = 0;
			for (const g of rings) for (const [c, fwd] of g.parts) { let s = 0; for (let j = 0; j < c.n - (c.loop ? 0 : 1); j++) { const k = (j + 1) % c.n; s += (c.P[2 * j] * c.P[2 * k + 1] - c.P[2 * k] * c.P[2 * j + 1]) / 2; } true_ += fwd ? s : -s; }
			if (lines.length === 1 && !lines[0].loop) {
				const l = lines[0], {P, n} = l, m = n - 1, dx = P[2 * m] - P[0], dy = P[2 * m + 1] - P[1], far = Math.hypot(dx, dy), ox = -dy / far, oy = dx / far, side = i => (P[2 * i] - P[0]) * ox + (P[2 * i + 1] - P[1]) * oy;
				let a = 0, b = 0, tt = 0, bent = 0;
				const fifth = [0, 0, 0, 0, 0], many = [0, 0, 0, 0, 0];
				for (let i = 0; i < n; i++) { const t = i / m - 0.5; a += side(i) / n; b += side(i) * t; tt += t * t; }
				b /= tt || 1;
				for (let i = 0; i < n; i++) { const t = i / m - 0.5, e = side(i) - a - b * t, k = Math.min(4, i * 5 / n | 0); bent += e * e / n; fifth[k] += e; many[k]++; }
				const bow = Math.max(...fifth.map((e, k) => Math.abs(e / many[k])));
				const p = a - b / 2, q = a + b / 2, ax = P[0] + ox * p, ay = P[1] + oy * p, bx = P[2 * m] + ox * (q - side(m)), by = P[2 * m + 1] + oy * (q - side(m)), wide = true_ / (far + (l.flat ? 0 : 0.785 * l.width));
				const under = () => { for (let i = off[r]; i < off[r + 1]; i++) { const x = pix[i] % w + 0.5 - ax, y = (pix[i] / w | 0) + 0.5 - ay, t = clamp((x * (bx - ax) + y * (by - ay)) / far ** 2, 0, 1); if (Math.hypot(x - t * (bx - ax), y - t * (by - ay)) > wide / 2 + 0.85) return false; } return true; };
				if (far > 14 && far > 8 * wide && wide > 0.3 && wide < 3 && bow < Math.min(0.2, 5 / far) && Math.sqrt(bent) < 0.33 && under()) return [{...l, P: Float64Array.of(ax, ay, bx, by), n: 2, width: wide}];
			}
			const drawn = lines.reduce((s, l) => s + l.width * l.length, 0);
			return lines.length && lines.every(l => l.width > 0.3 && l.even < Math.max(0.35, l.width * 0.22) && l.length > 28 && l.length > 9 * l.width) && length > 5 * drawn / length && Math.abs(drawn - true_) < 0.12 * true_ ? lines : null;
		};
		const piece = r => {
			if (holes[r]) return;
			const box = boxOfRegion(r);
			const {hex, opacity, fill, over, share, strength = opacity} = cls ? {...cls.paints[r], fill: cls.paints[r].hex} : paint.write(paint.fade(r)), rings = once(map.rings[r].filter(g => g.area > 0 || bareIn(g) || g.parts.some(([c]) => !later(c, r)))), attrs = `fill="${fill}"${opacity < 1 ? ` fill-opacity="${short(opacity)}"` : ''}`;
			if (!bare && !rank[r]) { points += 4; return say(`<rect width="${num(w)}" height="${num(h)}" ${attrs}/>`, hex, strength, {recognized: 'rect', style: 'solid', geom: {cx: w / 2, cy: h / 2, w, h, rot: 0}}, over, share, box); }
			const parts = rings.length === 1 && rings[0].parts.every(([c]) => !later(c, r) && !c.frame) ? rings[0].parts : null, only = parts && parts.length === 1 ? parts[0][0] : null;
			const prim = only ? fitted(only).prim || boxOf(only, only.fit) : parts && round(parts);
			if (prim) {
				const q = prim, turn = q.rot ? ` transform="rotate(${Math.round(q.rot * 18000 / Math.PI) / 100} ${num(q.cx)} ${num(q.cy)})"` : '';
				points += 4;
				if (q.kind === 'circle') return say(`<circle cx="${num(q.cx)}" cy="${num(q.cy)}" r="${num(q.r)}" ${attrs}/>`, hex, strength, {recognized: 'circle', style: 'solid', geom: {cx: q.cx, cy: q.cy, r: Math.max(0.5, q.r)}}, over, share, box);
				if (q.kind === 'ellipse') return say(`<ellipse cx="${num(q.cx)}" cy="${num(q.cy)}" rx="${num(q.rx)}" ry="${num(q.ry)}" ${attrs}${turn}/>`, hex, strength, {recognized: 'ellipse', style: 'solid', geom: {cx: q.cx, cy: q.cy, rx: q.rx, ry: q.ry, rot: q.rot}}, over, share, box);
				return say(`<rect x="${num(q.cx - q.w / 2)}" y="${num(q.cy - q.h / 2)}" width="${num(q.w)}" height="${num(q.h)}"${q.r ? ` rx="${num(q.r)}"` : ''} ${attrs}${turn}/>`, hex, strength, {recognized: 'rect', style: 'solid', ...(q.r && {corner: Math.round(q.r / Math.min(q.w, q.h) * 1000) / 1000}), geom: {cx: q.cx, cy: q.cy, w: q.w, h: q.h, rot: q.rot}}, over, share, box);
			}
			const lines = cfg.strokes && fill === hex && cfg.mode === 'color' && !rings.some(g => g.area < 0 && holes[beyond(g, r)]) ? asLines(r, rings) : null;
			if (lines) { for (const l of lines) line(l, hex, opacity, box); return; }
			const fill_ = (pen, hex, strength, shape, over, share) => { if (fill === hex && opacity === 1 && !over) { out.add(pen.text(), attrs, box); note(hex, strength, shape); } else say(`<path d="${pen.text()}" ${attrs}/>`, hex, strength, shape, over, share, box); };
			const pen = pathWriter(0, 0, GRID);
			if (!cfg.shapes) { if (outline(rings, r, pen).text()) { points += pen.points(); fill_(pen, hex, strength, null, over, share); } return; }
			const x0 = Math.min(...rings.map(g => g.x0)), y0 = Math.min(...rings.map(g => g.y0)), bw = Math.max(1, Math.max(...rings.map(g => g.x1)) - x0), bh = Math.max(1, Math.max(...rings.map(g => g.y1)) - y0), scale = Math.max(1, Math.min(16, Math.floor(262144 / Math.max(bw, bh)))), own = pathWriter(x0, y0, scale, true);
			outline(rings, r, Object.fromEntries(['move', 'line', 'curve', 'close'].map(f => [f, (...v) => { pen[f](...v); own[f](...v); }])));
			if (!pen.text()) return;
			points += pen.points();
			fill_(pen, hex, strength, {recognized: 'ornament', geom: {cx: x0 + bw / 2, cy: y0 + bh / 2, w: bw, h: bh, rot: 0}, ornament: {w: Math.round(bw * scale), h: Math.round(bh * scale), d: own.text(), nonzero: true}}, over, share);
		};
		return {
			map, order, hidden, piece, line, out, shapes, hexes, paint, points: () => points,
			hairs(mask) {
				const under = [0, 1, 2].map(() => new Float32Array(n)), seen = new Uint8Array(N);
				for (let p = 0; p < n; p++) if (mask[p]) seen[lab[p]] = 1;
				for (let r = 0; r < N; r++) if (seen[r]) { const f = paint.fade(r); for (let i = off[r]; i < off[r + 1]; i++) { const p = pix[i]; if (!mask[p]) continue; const t = paint.tone(f, p % w + 0.5, (p / w | 0) + 0.5); for (let c = 0; c < 3; c++) under[c][p] = t[c]; } }
				hairs(mask, under, pic, cfg, out, (hex, shape, more) => { hexes.add(hex); points += more; if (shape) shapes.push(shape); });
			},
			inked(r) {
				const lines = centerLines(r, pix, off[r], off[r + 1], lab, pic, mix, {...cfg, lineMost: 9}), whole = lines.length && lines.every(l => l.even <= Math.max(1.3, l.width * 0.4) && l.width < 13);
				if (whole) for (const l of lines) line(l, cls.paints[r].hex, 1, boxOfRegion(r)); else piece(r);
			},
			edges() { for (const c of map.chains) if (!c.frame) line({...c, P: c.P.slice(), width: 1.9}, cfg.color || '#181818', 1, [0, 0, w, h]); },
		};
	}
	function gradientName({L, U, w, h}) {
		let s = w * 31 + h;
		for (let p = 0, step = Math.max(1, L.length / 4096 | 0); p < L.length; p += step) s = Math.imul(s ^ (L[p] * 4095 | 0) ^ (U[p] * 4095 | 0) << 12, 16777619);
		return 'g' + (s >>> 0).toString(36) + '-';
	}

	function smaller(src, w0, h0, w, h) {
		const out = new Uint8Array(w * h * 4);
		for (let y = 0, o = 0; y < h; y++) {
			const y0 = Math.floor(y * h0 / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h0 / h));
			for (let x = 0; x < w; x++, o += 4) {
				const x0 = Math.floor(x * w0 / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w0 / w));
				let r = 0, g = 0, b = 0, a = 0;
				for (let v = y0; v < y1; v++) for (let q = (v * w0 + x0) * 4, e = q + (x1 - x0) * 4; q < e; q += 4) { const s = src[q + 3]; r += src[q] * s; g += src[q + 1] * s; b += src[q + 2] * s; a += s; }
				if (a) { out[o] = r / a + 0.5; out[o + 1] = g / a + 0.5; out[o + 2] = b / a + 0.5; out[o + 3] = a / ((x1 - x0) * (y1 - y0)) + 0.5; }
			}
		}
		return out;
	}
	function resized(s, x, y) {
		const both = Math.sqrt(x * y), g = s.geom && {...s.geom};
		if (!g) return {...s, cutWidth: s.cutWidth * both, pts: s.pts.map(p => [p[0] * x, p[1] * y, p[2]])};
		for (const k of ['cx', 'w', 'rx']) if (g[k] != null) g[k] *= x;
		for (const k of ['cy', 'h', 'ry']) if (g[k] != null) g[k] *= y;
		if (g.r != null) g.r *= both;
		return {...s, geom: g};
	}
	function evenness(src, w, h) {
		let same = 0, all = 0;
		for (let y = 0; y < h; y += 3) for (let x = 1; x < w; x += 2) { const o = (y * w + x) * 4; all++; if (src[o] === src[o - 4] && src[o + 1] === src[o - 3] && src[o + 2] === src[o - 2] && src[o + 3] === src[o - 1]) same++; }
		return same / (all || 1);
	}

	return function traceKernel(rgba, width, height, raw = {}, onProgress = null) {
		const W = width | 0, H = height | 0;
		if (!(W > 0 && H > 0) || !rgba || rgba.length < W * H * 4) throw new Error('Invalid image buffer for SVG trace.');
		const first = settings(raw || {}), size = Math.min(1, Math.sqrt(first.most * 1e6 / (W * H))), less = size < 0.7 && evenness(rgba, W, H) < 0.4, w = less ? Math.max(1, Math.round(W * size)) : W, h = less ? Math.max(1, Math.round(H * size)) : H, across = W / w, down = H / h;
		if (less) rgba = smaller(rgba, W, H, w, h);
		const report = f => { if (typeof onProgress === 'function') onProgress(f); }, head = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-rapier-traced="1"`;
		const read = (rgba, cfg) => {
			const pic = planes(plainLetters(rgba, w, h), w, h);
			if (cfg.mode !== 'color') for (let p = 0; p < pic.O.length; p++) { const o = pic.O[p] / CO; if (o > 0 && o < 1) { const k = clamp((o - 0.5) * 4 + 0.5, 0, 1) / o; for (const v of [pic.L, pic.U, pic.V, pic.O]) v[p] *= k; } }
			if (!pic.O.some(v => v > 0.02)) return null;
			cfg.grain = grainOf(pic, 1);
			const paper = grainOf(pic, 3) * 255;
			cfg.own += Math.min(cfg.speckMost, cfg.speck * paper) * cfg.calmest;
			cfg.dust *= Math.min(1, paper); cfg.stopNear += clamp(paper - 2, 0, 5) * 0.05; cfg.hold += Math.max(0, paper - 1.5) * 0.15;
			cfg.smooth += Math.min(2.5, cfg.quiet * paper); cfg.tolerance += Math.min(0.25, 0.1 * cfg.quiet * paper);
			cfg.limit = Math.max(cfg.limit, (cfg.calmest * Math.min(cfg.grainMost, cfg.grainy * paper) / 255) ** 2);
			report(0.05);
			const mix = edges(pic, cfg);
			GRID = cfg.grid || (mix.even > 0.3 ? 10 : 5);
			report(0.15);
			const sketch = cfg.mode === 'color' && !cfg.colors ? sketchOf(pic, mix, cfg) : null;
			return {cfg, pic, mix, sketch};
		};
		let seen = read(rgba, first);
		if (seen && !first.paper && first.mode === 'color') {
			const chalk = seen.sketch && chalky(seen.sketch, seen.pic, seen.cfg), bare = chalk ? null : lift(rgba, w, h, seen.cfg);
			if (chalk || !seen.sketch && bare && bare.keep) seen.cfg.paper = true;
			else if (bare && seen.sketch) seen.sketch.held = bare.inside;
			else if (bare) seen = read(bare.rgba, settings(raw || {}));
		}
		if (!seen) return {svg: head + '/>', shapes: [], width: W, height: H, stats: {colors: 0, shapes: 0, gradients: 0, points: 0, mode: 'empty'}};
		const {cfg, pic, mix, sketch} = seen;
		let sheet;
		if (sketch) {
			for (let c = cfg; ; c = {...c, sketchFirst: c.sketchFirst * 1.3, sketchFloor: c.sketchFloor * 1.3, sketchLeast: c.sketchLeast * 1.5}) { sheet = drawSketch(sketch, pic, mix, c); if (!(sheet.shapes.length > cfg.shapes)) break; }
		}
		else {
			const {lab, N, hair} = regions(pic, mix, cfg), cls = cfg.mode !== 'color' || cfg.colors ? classes(lab, N, mix, w, h, cfg) : null;
			report(0.6);
			sheet = makeSheet(pic, mix, lab, cls ? cls.N : N, hair && mix.even < 0.3 ? {...cfg, strokes: false} : cfg, cls);
			report(0.75);
			if (cfg.mode === 'coloring') sheet.edges();
			else for (const r of sheet.order) if (!sheet.hidden(r)) { if (cfg.mode === 'line-art') sheet.inked(r); else sheet.piece(r); }
			if (hair && !cls) sheet.hairs(hair);
		}
		const {out, shapes, hexes, paint} = sheet;
		report(1);
		return {
			svg: `${head}>${paint.defs.length ? `<defs>${paint.defs.join('')}</defs>` : ''}<g transform="scale(${less ? `${+(across / GRID).toFixed(6)} ${+(down / GRID).toFixed(6)}` : String(1 / GRID).replace(/^0/, '')})">${out.text()}</g></svg>`,
			shapes: less ? shapes.map(s => resized(s, across, down)) : shapes, width: W, height: H, stats: {colors: hexes.size, shapes: out.all.length, gradients: paint.defs.length, points: sheet.points(), mode: cfg.mode},
		};
	};
}

const traceKernel = makeTracer();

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
const traceKernel = (${makeTracer.toString()})();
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
