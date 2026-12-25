// SPDX-License-Identifier: MIT
const MOST = [[1, 8, 7], [20, 4, 3.6], [50, 2, 1.55], [70, 0.8, 1.48], [85, 0.8, 1.46], [90, 0.8, 1.455], [100, 0.8, 1.42]];
export function limits(quality) {
	const at = Math.max(1, MOST.findIndex(([q]) => quality <= q)), [low, high] = [MOST[at - 1], MOST[at]], share = (quality - low[0]) / (high[0] - low[0]);
	return {field: low[1] + share * (high[1] - low[1]), loss: low[2] + share * (high[2] - low[2])};
}

const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const LINEAR = Float64Array.from({length: 256}, (_, i) => linear(i / 255));
const curve = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
const LIGHTNESS = Float64Array.from({length: 4097}, (_, i) => 116 * curve(i / 4096) - 16);
const LEAST = 4;
const DEGREE = 180 / Math.PI, SEVEN = 25 ** 7;

function difference(a1, b1, a2, b2) {
	const far = c => Math.sqrt(c ** 7 / (c ** 7 + SEVEN)), G = 1.5 - 0.5 * far((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2);
	const x1 = a1 * G, x2 = a2 * G, c1 = Math.hypot(x1, b1), c2 = Math.hypot(x2, b2), mean = (c1 + c2) / 2;
	if (!mean) return 0;
	const hue = Math.atan2((c1 && b1 / c1) + (c2 && b2 / c2), (c1 && x1 / c1) + (c2 && x2 / c2)), at = (k, degrees) => Math.cos(k * hue + degrees / DEGREE);
	const T = 1 - 0.17 * at(1, -30) + 0.24 * at(2, 0) + 0.32 * at(3, 6) - 0.2 * at(4, -63);
	const u = (c2 - c1) / (1 + 0.045 * mean), v = (x1 * b2 < x2 * b1 ? -1 : 1) * Math.sqrt(Math.max(0, 2 * (c1 * c2 - x1 * x2 - b1 * b2))) / (1 + 0.015 * mean * T);
	const away = ((hue * DEGREE + 360) % 360 - 275) / 25;
	return Math.sqrt(Math.max(0, u * u + v * v - 2 * Math.sin(60 / DEGREE * Math.exp(-away * away)) * far(mean) * u * v));
}
function lab(r, g, b) {
	const y = curve(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
	return [116 * y - 16, 500 * (curve((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047) - y), 200 * (y - curve((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883))];
}

export function colorsMoved(before, after, width, height) {
	const across = Math.ceil(width / 16), down = Math.ceil(height / 16), count = across * down;
	const means = new Float64Array(count * 6), losses = new Float64Array(count), even = new Uint8Array(count);
	for (let row = 0, at = 0; row < down; row++) for (let column = 0; column < across; column++, at++) {
		const x0 = column * 16, x1 = Math.min(width, x0 + 16), y1 = Math.min(height, row * 16 + 16), size = (x1 - x0) * (y1 - row * 16);
		let r = 0, g = 0, b = 0, R = 0, G = 0, B = 0, lr = 0, lg = 0, lb = 0, LR = 0, LG = 0, LB = 0, sum = 0, squares = 0, read = 0;
		let r0 = 255, r9 = 0, g0 = 255, g9 = 0, b0 = 255, b9 = 0;
		for (let y = row * 16; y < y1; y++) for (let x = x0, i = (y * width + x0) * 4; x < x1; x++, i += 4) {
			let p = before[i], q = before[i + 1], s = before[i + 2], P = after[i], Q = after[i + 1], S = after[i + 2];
			const alpha = before[i + 3], shown = after[i + 3];
			if (alpha < 255) { const white = 255 - alpha; p = (p * alpha / 255 + white + 0.5) | 0; q = (q * alpha / 255 + white + 0.5) | 0; s = (s * alpha / 255 + white + 0.5) | 0; }
			if (shown < 255) { const white = 255 - shown; P = (P * shown / 255 + white + 0.5) | 0; Q = (Q * shown / 255 + white + 0.5) | 0; S = (S * shown / 255 + white + 0.5) | 0; }
			if (p < r0) r0 = p; if (p > r9) r9 = p; if (q < g0) g0 = q; if (q > g9) g9 = q; if (s < b0) b0 = s; if (s > b9) b9 = s;
			r += p; g += q; b += s; R += P; G += Q; B += S;
			const lp = LINEAR[p], lq = LINEAR[q], ls = LINEAR[s];
			lr += lp; lg += lq; lb += ls; LR += LINEAR[P]; LG += LINEAR[Q]; LB += LINEAR[S];
			if (!(x & 1 || y & 1)) { const light = LIGHTNESS[(0.2126729 * lp + 0.7151522 * lq + 0.072175 * ls) * 4096 | 0]; sum += light; squares += light * light; read++; }
		}
		means.set([r / size, g / size, b / size, R / size, G / size, B / size], at * 6);
		even[at] = size === 256 && r9 - r0 <= 6 && g9 - g0 <= 6 && b9 - b0 <= 6 ? 1 : 0;
		const busy = 1 + Math.sqrt(Math.max(0, squares / read - (sum / read) ** 2)) / 8, [, a1, b1] = lab(lr / size, lg / size, lb / size), [, a2, b2] = lab(LR / size, LG / size, LB / size);
		losses[at] = (difference(a1, b1, a2, b2) / busy) ** 4;
	}
	let field = 0, loss = 0;
	for (let from = 0; from < count; from++) if (even[from]) {
		const squares = [from], sums = new Float64Array(6);
		even[from] = 0;
		for (let n = 0; n < squares.length; n++) {
			const at = squares[n], column = at % across;
			for (let c = 0; c < 6; c++) sums[c] += means[at * 6 + c];
			for (const next of [column ? at - 1 : -1, column + 1 < across ? at + 1 : -1, at - across, at + across]) {
				if (!even[next]) continue;
				if ([0, 1, 2].every(c => Math.abs(means[next * 6 + c] - means[at * 6 + c]) <= 3 && Math.abs(means[next * 6 + c] - means[from * 6 + c]) <= 6)) { even[next] = 0; squares.push(next); }
			}
		}
		if (squares.length * 25600 < width * height) continue;
		if ([0, 1, 2].every(c => Math.abs(sums[c] - sums[c + 3]) < LEAST * squares.length)) continue;
		const [L1, a1, b1, L2, a2, b2] = [0, 3].flatMap(k => lab(...[0, 1, 2].map(c => linear(sums[k + c] / squares.length / 255))));
		const middle = (L1 + L2) / 2 - 50, light = (L1 - L2) / (1 + 0.015 * middle * middle / Math.sqrt(20 + middle * middle));
		field = Math.max(field, Math.hypot(difference(a1, b1, a2, b2), light));
	}
	const parts = n => { const at = []; for (let a = 0; a + 16 < n; a += 8) at.push(a); at.push(Math.max(0, n - 16)); return at; };
	for (const y0 of parts(down)) for (const x0 of parts(across)) {
		const y1 = Math.min(down, y0 + 16), x1 = Math.min(across, x0 + 16);
		let sum = 0;
		for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += losses[y * across + x];
		loss = Math.max(loss, sum / ((y1 - y0) * (x1 - x0)));
	}
	loss = loss ** 0.25;
	return {field, loss};
}

function shrunk({data, width, height}, across, down) {
	const out = new Uint8ClampedArray(across * down * 4).fill(255);
	const back = v => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
	for (let row = 0; row < down; row++) for (let column = 0; column < across; column++) {
		const x0 = Math.floor(column * width / across), x1 = Math.max(x0 + 1, Math.floor((column + 1) * width / across));
		const y0 = Math.floor(row * height / down), y1 = Math.max(y0 + 1, Math.floor((row + 1) * height / down)), size = (x1 - x0) * (y1 - y0), sums = [0, 0, 0];
		for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
			const i = (y * width + x) * 4, alpha = data[i + 3] / 255;
			for (let c = 0; c < 3; c++) sums[c] += LINEAR[data[i + c]] * alpha + 1 - alpha;
		}
		for (let c = 0; c < 3; c++) out[(row * across + column) * 4 + c] = back(sums[c] / size);
	}
	return out;
}

export function keptColors(picture, shown, quality) {
	const {width, height, bitDepth = 8, transferFunction = 'srgb'} = picture, samples = width * height * 4;
	if (transferFunction !== 'srgb' || /linear/.test(picture.colorSpace) || picture.data.length !== samples || shown.data.length !== shown.width * shown.height * 4) return null;
	let data = picture.data;
	if (data instanceof Uint16Array && bitDepth === 16) {
		const wide = data; data = new Uint8Array(samples);
		for (let i = 0; i < samples; i++) data[i] = (wide[i] * 255 + 32767) / 65535;
	}
	else if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return null;
	if (shown.width !== width || shown.height !== height) data = shrunk({data, width, height}, shown.width, shown.height);
	const {field, loss} = colorsMoved(data, shown.data, shown.width, shown.height), most = limits(quality);
	return field <= most.field && loss <= most.loss;
}
