// SPDX-License-Identifier: AGPL-3.0-only
export function traceBodies(shapes, width, height, few = 1200) {
	if (shapes.length <= few) return shapes;
	const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
	const hex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

	function outlines({geom: g, ornament: o}, scale) {
		const t = o.d.match(/[Mlcz]|-?\d+(?:\.\d+)?/g), sx = g.w / o.w * scale, sy = g.h / o.h * scale, ox = (g.cx - g.w / 2) * scale, oy = (g.cy - g.h / 2) * scale, rings = [];
		let d = '', i = 0, command = '', x = 0, y = 0, fromX = 0, fromY = 0, X = 0, Y = 0, startX = 0, startY = 0, ring = null;
		const put = () => ring.push(X / scale, Y / scale);
		while (i < t.length) {
			if (/[Mlcz]/.test(t[i])) command = t[i++];
			if (command === 'z') { d += 'z'; x = fromX; y = fromY; X = startX; Y = startY; command = ''; continue; }
			if (command === 'M') {
				x = fromX = +t[i++]; y = fromY = +t[i++]; X = startX = Math.round(ox + x * sx); Y = startY = Math.round(oy + y * sy);
				d += 'M' + X + ' ' + Y; rings.push(ring = []); put(); command = 'l'; continue;
			}
			const at = [];
			for (let k = command === 'c' ? 3 : 1; k--;) at.push(+t[i++], +t[i++]);
			const to = at.map((v, k) => Math.round(k & 1 ? oy + (y + v) * sy : ox + (x + v) * sx)), last = to.length - 2;
			d += command + to.map((v, k) => v - (k & 1 ? Y : X)).join(' ');
			if (last) for (const s of [0.25, 0.5, 0.75]) { const m = 1 - s, w = [m * m * m, 3 * m * m * s, 3 * m * s * s, s * s * s]; ring.push((w[0] * X + w[1] * to[0] + w[2] * to[2] + w[3] * to[4]) / scale, (w[0] * Y + w[1] * to[1] + w[2] * to[3] + w[3] * to[5]) / scale); }
			x += at[last]; y += at[last + 1]; X = to[last]; Y = to[last + 1]; put();
		}
		return {d, rings};
	}

	function covers(rings, width, height, seen) {
		const out = [], rows = new Map();
		for (const r of rings) for (let i = 0, n = r.length; i < n; i += 2) {
			let x0 = r[i], y0 = r[i + 1], x1 = r[(i + 2) % n], y1 = r[(i + 3) % n], turn = 1;
			if (y0 > y1) { [x0, y0, x1, y1] = [x1, y1, x0, y0]; turn = -1; }
			for (let y = Math.max(0, Math.ceil(y0 - 0.5)); y < height && y + 0.5 < y1; y++) {
				let row = rows.get(y); if (!row) rows.set(y, row = []);
				row.push([x0 + (y + 0.5 - y0) * (x1 - x0) / (y1 - y0), turn]);
			}
		}
		for (const [y, row] of rows) {
			row.sort((a, b) => a[0] - b[0]);
			for (let k = 0, turns = 0; k < row.length - 1; k++) { turns += row[k][1]; if (turns) for (let x = Math.max(0, Math.ceil(row[k][0] - 0.5)); x < width && x + 0.5 < row[k + 1][0]; x++) out.push(y * width + x); }
		}
		if (!out.length) for (const r of rings) for (let i = 0; i < r.length; i += 2) { const x = r[i] | 0, y = r[i + 1] | 0; if (x >= 0 && y >= 0 && x < width && y < height) out.push(y * width + x); }
		return out;
	}
	const w = Math.ceil(width), h = Math.ceil(height), scale = Math.max(1, Math.min(16, Math.floor(262144 / Math.max(w, h)))), top = new Int32Array(w * h).fill(-1), rows = [];
	const paper = shapes[0].recognized === 'rect' && shapes[0].ink ? rgb(shapes[0].ink) : [255, 255, 255];
	for (const item of shapes) {
		if (item.recognized !== 'ornament' || !item.ornament.nonzero) {
			const at = rows.push({item}) - 1, g = item.geom, turned = g?.rot ? Math.hypot(g.w ?? 2 * g.rx, g.h ?? 2 * g.ry) / 2 : 0, rx = turned || (g?.r ?? g?.rx ?? g?.w / 2), ry = turned || (g?.r ?? g?.ry ?? g?.h / 2);
			const box = g ? [g.cx - rx, g.cy - ry, g.cx + rx, g.cy + ry] : [0, 0, w, h];
			for (let y = Math.max(0, box[1] | 0); y < Math.min(h, Math.ceil(box[3])); y++) top.fill(at, y * w + Math.max(0, box[0] | 0), y * w + Math.min(w, Math.ceil(box[2])));
			continue;
		}
		const strength = item.opacity ?? 1, ink = rgb(item.ink), tone = ink.map((v, c) => (v - paper[c]) * strength), {d, rings} = outlines(item, scale), under = covers(rings, w, h);
		let least = -1;
		for (const p of under) if (top[p] > least) least = top[p];
		if (strength < 1) least++;
		let best = -1, off = strength < 1 ? 3 : 2;
		for (let i = rows.length - 1; i >= Math.max(0, least); i--) {
			const b = rows[i];
			if (!b.d || (b.strength < 1) !== (strength < 1) || b.length + d.length > 900000) continue;
			const far = Math.max(...b.tone.map((v, c) => Math.abs(v - tone[c])));
			if (far < off) { off = far; best = i; }
		}
		if (best < 0) best = rows.push({d: [], length: 0, tone: [0, 0, 0], strength, weight: 0, box: [Infinity, Infinity, -Infinity, -Infinity]}) - 1;
		const b = rows[best], g = item.geom, weight = under.length, share = weight / (b.weight += weight);
		b.d.push(d); b.length += d.length; b.tone = b.tone.map((v, c) => v + (tone[c] - v) * share); b.strength += (strength - b.strength) * share;
		b.box = [Math.min(b.box[0], g.cx - g.w / 2), Math.min(b.box[1], g.cy - g.h / 2), Math.max(b.box[2], g.cx + g.w / 2), Math.max(b.box[3], g.cy + g.h / 2)];
		for (const p of under) top[p] = Math.max(top[p], best);
	}
	return rows.map(b => {
		if (b.item) return b.item;
		const x = Math.floor(b.box[0]), y = Math.floor(b.box[1]), bw = Math.max(1, Math.ceil(b.box[2]) - x), bh = Math.max(1, Math.ceil(b.box[3]) - y), dx = x * scale, dy = y * scale;
		return {recognized: 'ornament', geom: {cx: x + bw / 2, cy: y + bh / 2, w: bw, h: bh, rot: 0}, ink: hex(b.tone.map((v, c) => paper[c] + v / b.strength)), ...(b.strength < 1 && {opacity: b.strength}),
			ornament: {w: bw * scale, h: bh * scale, d: b.d.join('').replace(/M(-?\d+) (-?\d+)/g, (_, mx, my) => 'M' + (mx - dx) + ' ' + (my - dy)), nonzero: true}};
	});
}

export function bodiesWorkerSource(tracer) {
	return tracer + `
const traceBodies = ${traceBodies.toString()};
const answer = self.postMessage.bind(self), begin = self.onmessage;
self.onmessage = event => {
	self.postMessage = event.data?.options?.bodies ? reply => answer(reply.shapes ? {...reply, shapes: traceBodies(reply.shapes, reply.width, reply.height)} : reply) : answer;
	begin(event);
};
`;
}
